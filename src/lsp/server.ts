// LSP server for Typed BSL.
//
// Features:
//   * diagnostics on open/save: syntax errors from the parser and type errors
//     from the checker, mapped to the source spans;
//   * hover: inferred type of the identifier under the cursor;
//   * definition: jump to the declaration of an identifier within the file.
//
// The server is transport-agnostic and works over stdio. It keeps a document
// store keyed by URI and re-checks a document on change (debounce handled by
// the client; the server responds to didChange synchronously).

import { parse } from "../parser/parser.js";
import type * as A from "../ast/nodes.js";
import type { Span } from "../ast/span.js";
import { DiagnosticBag } from "../diagnostics.js";
import { Checker } from "../checker/checker.js";
import { parse as parseSource } from "../parser/parser.js";
import { parseDeclsFile } from "./decls-cache.js";
import { DeclsIndex, type DeclsLike } from "./decls-index.js";
import { inferTypeAt } from "./infer.js";
import { queryTypeDeclarations } from "./query-types.js";
import { collectObservations, typeAtOffset } from "./type-at-offset.js";
import type { ColumnType } from "../tooling/query.js";
import * as T from "../types/types.js";
import {
  filterByPrefix,
  globalNames,
  managerPathItems,
  memberPrefixAt,
  membersOf,
  moduleNames,
  typeObjectItems,
  wordPrefixAt,
} from "./completion.js";
import type { CompletionItem } from "./completion.js";
import { metadataAliases, resolveTypeForLsp } from "./infer-types.js";
import { isObjectRefKey } from "./metadata-keys.js";
import { managerMembers, referenceMembers } from "./manager-methods.js";
import type { Connection, JsonRpcRequest, JsonRpcNotification, JsonRpcResponse } from "./connection.js";

export interface ServerOptions {
  strict: boolean;
  /**
   * Разбор текста запроса в колонки с типами (из `tsl queries --decls …`).
   * Если не задан, типы литералов `"ВЫБРАТЬ …"` не выводятся.
   */
  queryColumns?: (text: string) => { columns: { name: string; type: ColumnType }[] };
  /**
   * Тексты деклараций конфигурации (`tsl decls`; собранные генератором из
   * XML или прочитанные из `decls.tsl`). Проверяются впереди модуля —
   * типы метаданных (`СправочникСсылка.X`) доступны в файле.
   */
  decls?: string[];
  /**
   * Пути файлов деклараций (параллельно `decls`): по ним читается/пишется
   * кеш разбора (`<файл>.astcache`) — старт без разбора на 2 с.
   */
  declsPaths?: string[];
  /** Мягкие проверки для обычного 1С-кода (как `tsl check --compat`). */
  compat?: boolean;
}

interface Document {
  uri: string;
  text: string;
  version: number;
}

/** Результат проверки документа — кэшируется по (вер. документа + декларации). */
interface CheckedDoc {
  version: number;
  /** `uri`, как его прислал клиент (не путь!). */
  uri: string;
  file: A.SourceFile;
  checked: A.SourceFile;
  bag: DiagnosticBag;
  module: string;
}

interface LspPosition {
  line: number;
  character: number;
}

interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

const URI_SCHEME = "file:" as const;

/** Пустой диапазон для синтетических выражений типов. */
/** Префиксы имён типов метаданных в написании 1С. */
const META_DISPLAY = new Map<string, string>([
  ["справочникссылка", "СправочникСсылка"],
  ["документссылка", "ДокументСсылка"],
  ["планобменассылка", "ПланОбменаСсылка"],
  ["планвидовхарактеристикссылка", "ПланВидовХарактеристикСсылка"],
  ["бизнеспроцессссылка", "БизнесПроцессСсылка"],
  ["задачассылка", "ЗадачаСсылка"],
  ["справочникобъект", "СправочникОбъект"],
  ["документобъект", "ДокументОбъект"],
  ["планобменаобъект", "ПланОбменаОбъект"],
  ["планвидовхарактеристикобъект", "ПланВидовХарактеристикОбъект"],
]);

const EMPTY_SPAN: Span = {
  file: "",
  start: { line: 1, column: 1, offset: 0 },
  end: { line: 1, column: 1, offset: 0 },
};


export class TypedBslServer {
  private readonly docs = new Map<string, Document>();
  /** Соединение закрыто — дальше писать в него нельзя. */
  private closed = false;
  /**
   * Кэш проверки: `didOpen`/`didChange` перепроверяют документ один раз, а
   * `completion`/`hover`/`definition` берут готовое. Иначе каждый запрос
   * заново парсит и проверяет модуль с декларациями (секунды).
   */
  private readonly checked = new Map<string, CheckedDoc>();
  /** Псевдонимы деклараций (дорогие: 4 тыс. привязок) — строятся один раз. */
  private aliasesCache: Map<string, A.TypeExpr> | null = null;
  /** Кэш «последнего шанса» подсказок по имени члена. */
  private anyMembersCache = new Map<string, CompletionItem[]>();
  /** Платформенные ключи деклараций (`#1c …`) — один раз. */
  private platformKeysCache: string[] | null = null;
  /** Текст, для которого посчитан `light:`-кэш (текст запроса может меняться). */
  private lightText = "";
  /** Очередь фоновых проверок (по одному документу, без накопления). */
  private backgroundJob: Promise<void> = Promise.resolve();
  /** Таймеры отложенной полной проверки (debounce набора). */
  private readonly fullCheckTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Задержка полной проверки после изменения (мс): не блокировать подсказки. */
  private readonly fullCheckDelayMs = 100;
  /** Ключ кеша псевдонимов (тексты деклараций; не зависят от файла). */
  private aliasesCacheKey = "";
  /** Исходное написание имён объектов из `#1c`-привязок (для подписей). */
  private readonly platformNames = new Map<string, string>();
  /** Разобранные декларации (дорогой разбор ~2 с: 12 тыс. объявлений). */
  private declsFiles: A.SourceFile[] | null = null;
  /** Индекс по разобранным декларациям (один раз на процесс). */
  private declsIndexCache: DeclsIndex | null = null;
  /**
   * Наблюдения чекера на документ (совмещённый модуль с декларациями —
   * ~8 с). Считаются один раз на версию; подсказки и hover их не ждут, если
   * есть быстрый путь, но второе нажатие уже отвечает мгновенно.
   */
  private readonly observationsCache = new Map<string, { version: number; list: { span: Span; type: T.Type }[] }>();
  /** Наблюдения лёгкого прохода (без деклараций) по версии документа. */
  private readonly lightObsCache = new Map<string, { version: number; list: { span: Span; type: T.Type }[] }>();
  /** Фоновые пересчёты наблюдений: "uri@версия" — уже считается. */
  private readonly backgroundObs = new Set<string>();

  constructor(
    private readonly conn: Connection,
    private readonly options: ServerOptions = { strict: false },
  ) {}

  listen(): void {
    // Декларации (кеш разбора или разбор) читаем на старте, в фоне — до
    // первого нажатия, не задерживая `initialize`.
    setTimeout(() => this.typeAliasesWithMeta(), 0);
    this.conn.onMessage((msg) => this.dispatch(msg));
    this.conn.onClose(() => {
      this.closed = true;
    });
    this.conn.listen();
  }

  private dispatch(msg: JsonRpcRequest | JsonRpcNotification): void {
    if (process.env.LSPDBG) process.stderr.write(`LSP <- ${msg.method}\n`);
    const id = "id" in msg ? msg.id : undefined;
    const isRequest = id !== undefined;
    try {
      switch (msg.method) {
        case "initialize":
          this.reply(id, {
            capabilities: {
              textDocumentSync: 1, // full
              hoverProvider: true,
              definitionProvider: true,
              codeActionProvider: true,
              completionProvider: { triggerCharacters: ["."] },
            },
            serverInfo: { name: "typed-bsl", version: "0.1.0" },
          });
          return;
        case "initialized":
        case "$/cancelRequest":
          return;
        case "shutdown":
          this.reply(id, null);
          return;
        case "exit":
          process.exit(0);
          return;
        case "textDocument/didOpen":
          this.didOpen(msg.params);
          return;
        case "textDocument/didChange":
          this.didChange(msg.params);
          return;
        case "textDocument/didSave":
          this.didSave(msg.params);
          return;
        case "textDocument/didClose":
          this.didClose(msg.params);
          return;
        case "textDocument/hover":
          this.reply(id, this.hover(msg.params));
          return;
        case "textDocument/completion":
          if (process.env.LSPDBG2) process.stderr.write(`DBG dispatch completion ${Date.now()}\n`);
          if (process.env.LSPDBG2) process.stderr.write(`SCOMP ${JSON.stringify(msg.params).slice(-120)}\n`);
          this.reply(id, this.completion(msg.params));
          if (process.env.LSPDBG2) process.stderr.write(`DBG completion done ${Date.now()}\n`);
          return;
        case "textDocument/definition":
          this.reply(id, this.definition(msg.params));
          return;
        case "textDocument/codeAction":
          this.reply(id, this.codeActions(msg.params));
          return;
        default:
          if (isRequest) this.fail(id, -32601, `Unsupported method: ${msg.method}`);
      }
    } catch (e) {
      if (isRequest) this.fail(id, -32603, e instanceof Error ? e.message : String(e));
    }
  }

  // ===== document sync =====

  private didOpen(params: unknown): void {
    const p = params as { textDocument: { uri: string; text: string; version: number } };
    this.docs.set(p.textDocument.uri, {
      uri: p.textDocument.uri,
      text: p.textDocument.text,
      version: p.textDocument.version,
    });
    this.publishLight(p.textDocument.uri);
    this.publishFull(p.textDocument.uri);
  }

  private didChange(params: unknown): void {
    const p = params as {
      textDocument: { uri: string; version: number };
      contentChanges: { text: string }[];
    };
    const doc = this.docs.get(p.textDocument.uri);
    if (!doc) return;
    const last = p.contentChanges[p.contentChanges.length - 1];
    if (last) doc.text = last.text;
    doc.version = p.textDocument.version;
    this.publishLight(doc.uri);
    this.publishFull(doc.uri);
  }

  private didSave(params: unknown): void {
    const p = params as { textDocument: { uri: string } };
    this.publishDiagnostics(p.textDocument.uri);
  }

  private didClose(params: unknown): void {
    const p = params as { textDocument: { uri: string } };
    this.docs.delete(p.textDocument.uri);
    this.conn.send({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: { uri: p.textDocument.uri, diagnostics: [] },
    });
  }

  // ===== diagnostics =====

  /** Проверить документ (и положить в кэш по версии). */
  private refresh(uri: string): CheckedDoc | null {
    const checked = this.checkDocument(uri, true);
    if (checked) this.checked.set(uri, checked);
    return checked;
  }

  /**
   * Полная проверка с декларациями (секунды на УТ). На изменениях документа
   * она перезапускается, поэтому предыдущая отменяется — иначе запросы
   * копятся в очереди (completion ждёт её конца и упирается в таймаут).
   */
  /**
   * Проверка с декларациями. На УТ это секунды: не держим редактор —
   * лёгкая диагностика уже отправлена, полная — в следующем цикле.
   */
  private publishFull(uri: string): void {
    // Одна фоновая задача на документ: новое изменение отменяет предыдущую
    // (иначе проверки копятся в очереди и подсказки ждут их).
    //
    // Проверка с декларациями синхронная и занимает секунды (48 тыс. строк
    // `decls.tsl`), поэтому пока идёт набор, не запускаем её: debounce.
    // Иначе первое же нажатие после `didChange` ставит проверку в очередь
    // перед запросом подсказок, и автодополнение «отваливается» по времени.
    const version = this.docs.get(uri)?.version;
    const pending = this.fullCheckTimers.get(uri);
    if (pending) clearTimeout(pending);
    const timer = setTimeout(() => {
      this.fullCheckTimers.delete(uri);
      this.backgroundJob = this.backgroundJob
        .then(() =>
          Promise.resolve().then(() => {
            if (this.docs.get(uri)?.version !== version) return;
            const full = this.checkDocument(uri, false);
            if (!full) return;
            this.checked.set(uri, full);
            this.publishDiagnosticsFrom(full);
            // Наблюдения для подсказок/hover — тоже здесь: один проход вместо
            // повторного разбора с декларациями на каждое нажатие.
            this.computeObservations(uri, full);
          }),
        )
        .catch(() => {
          /* проверка не удалась — лёгкая диагностика уже отправлена */
        });
    }, this.fullCheckDelayMs);
    this.fullCheckTimers.set(uri, timer);
  }

  /** Вычислить наблюдения текущей версии (для подсказок и hover). */
  private computeObservations(uri: string, res: CheckedDoc): void {
    if (!this.options.decls || this.options.decls.length === 0) return;
    const doc = this.docs.get(uri);
    if (!doc || doc.version !== res.version) return;
    const list = collectObservations(res.checked, {
      strict: this.options.strict,
      compat: this.options.compat,
      moduleName: res.module,
      queryColumns: this.options.queryColumns,
    });
    this.observationsCache.set(uri, { version: res.version, list });
  }

  private checkDocument(uri: string, _bump: boolean): CheckedDoc | null {
    const doc = this.docs.get(uri);
    if (!doc) return null;
    const path = uriToPath(uri);
    const { file, diagnostics } = parse(path, doc.text);
    const module = moduleNameOf(path);
    // Отладка: что реально пришло серверу и какие декларации у него есть.
    // Декларации конфигурации (в т.ч. собранные генератором из XML) —
    // фон: типы метаданных доступны, их диагностика не показывается.
    let checked: A.SourceFile = file;
    if (!diagnostics.hasErrors) {
      if (this.options.decls && this.options.decls.length > 0 && !isDeclsPath(path)) {
        // Как и при автодополнении: типы модуля — первыми (они должны быть
        // видны впереди деклараций), тела — после. Иначе объявления модуля
        // идут после `decls` и проверка их не находит.
        const types = file.items.filter((i) => i.kind === "TypeAliasDecl" || i.kind === "PlatformTypeMap");
        const rest = file.items.filter((i) => i.kind !== "TypeAliasDecl" && i.kind !== "PlatformTypeMap");
        const items: A.SourceFile["items"] = [...types];
        for (const declFile of this.decls()) items.push(...declFile.items);
        items.push(...rest);
        checked = { kind: "SourceFile", file: path, items, span: file.span };
      }
      new Checker(diagnostics, {
        strict: this.options.strict,
        compat: this.options.compat,
        returnCheck: "off",
        moduleName: module,
        queryColumns: this.options.queryColumns,
      }).checkModule(checked);
    }
    return { version: doc.version, uri, file, checked, bag: diagnostics, module };
  }

  /**
   * Лёгкая проверка для подсказок: модуль без деклараций (5 мс вместо
   * секунд на УТ). Типы деклараций точечно — у приёмника (`Справочники.X`).
   */
  private cachedLight(uri: string, text?: string, trace?: (step: string, ms: number) => void): CheckedDoc | null {
    const doc = this.docs.get(uri);
    if (!doc) return null;
    const key = `light:${uri}`;
    const source = text ?? doc.text;
    const cached = this.checked.get(key);
    if (cached && cached.version === doc.version && this.lightText === source) return cached;
    const path = uriToPath(uri);
    const t0 = performance.now();
    const { file, diagnostics } = parse(path, source);
    trace?.("parse", performance.now() - t0);
    const t1 = performance.now();
    if (!diagnostics.hasErrors) {
      // Лёгкая проверка — только синтаксис и грубые ошибки, без режима
      // совместимости (иначе 1С-код даёт W3000 пачками): полная — своим ходом.
      new Checker(diagnostics, {
        strict: this.options.strict,
        returnCheck: "off",
        moduleName: moduleNameOf(path),
      }).checkModule(file);
    }
    trace?.("check", performance.now() - t1);
    const fresh: CheckedDoc = {
      version: doc.version,
      uri,
      file,
      checked: file,
      bag: diagnostics,
      module: moduleNameOf(path),
    };
    this.checked.set(key, fresh);
    this.lightText = source;
    return fresh;
  }

  /** Проверка документа из кэша (или полная, если версия изменилась). */
  private cachedCheck(uri: string): CheckedDoc | null {
    const doc = this.docs.get(uri);
    if (!doc) return null;
    const cached = this.checked.get(uri);
    if (cached && cached.version === doc.version) return cached;
    const fresh = this.checkDocument(uri, false);
    if (fresh) this.checked.set(uri, fresh);
    return fresh;
  }

  /** Чекер модуля с подключённым разбором запросов (для hover и действий). */
  private queryChecker(module: string): Checker | null {
    if (!this.options.queryColumns) return null;
    return new Checker(new DiagnosticBag(), {
      strict: this.options.strict,
      moduleName: module,
      queryColumns: this.options.queryColumns,
    });
  }

  /**
   * Быстрая диагностика — только при отсутствии деклараций. С декларациями
   * лёгкий проход не видит типов конфигурации и даёт ложные W3080/W3090
   * (публиковать их нельзя: полный проход следом даст верные).
   */
  private publishLight(uri: string): void {
    if (this.options.decls && this.options.decls.length > 0) return;
    const res = this.cachedLight(uri);
    if (res) this.publishDiagnosticsFrom(res);
  }

  private publishDiagnostics(uri: string): void {
    const res = this.cachedCheck(uri);
    if (!res) return;
    this.publishDiagnosticsFrom(res);
  }

  private publishDiagnosticsFrom(res: CheckedDoc): void {
    // Клиент мог закрыть соединение (`tsl serve`, отладочные пробы) — не шумим.
    if (this.closed) return;
    const uri = res.uri;
    const diagnostics = res.bag.items.map((d) => ({
      range: spanToRange(d.span),
      severity: d.severity === "error" ? 1 : d.severity === "warning" ? 2 : 3,
      code: d.code,
      source: "typed-bsl",
      message: d.message,
    }));
    this.conn.send({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: { uri, diagnostics },
    });
  }

  // ===== completion =====

  /**
   * Подсказки при наборе: после `Имя.` — члены типа из деклараций
   * (методы `Массив`, поля структур, результата запроса), отдельно —
   * процедуры/функции и параметры модуля.
   */
  private completion(params: unknown): { isIncomplete: boolean; items: CompletionItem[] } {
    const p = params as { textDocument: { uri: string }; position: LspPosition };
    // Подсказки не должны ждать полной проверки с декларациями (секунды):
    // ниже — лёгкий проход (парсинг + чекер без деклараций), а типы
    // деклараций достаются точечно (manager/struct).
    const doc = this.docs.get(p.textDocument.uri);
    if (!doc) return { isIncomplete: false, items: [] };
    // Незаконченная строка (`Числа.` — неполное выражение) ломает разбор
    // (и весь модуль теряет последующие объявления). Дополняем каждую строку,
    // которая не разбирается сама, до парсинга.
    const typed = completeForCompletion(doc.text, p.position.line, p.position.character);

    // Подсказки не должны ждать полной проверки с декларациями (секунды):
    // лёгкий проход (парсинг + чекер без деклараций), типы деклараций —
    // точечно у приёмника.

    const res = this.cachedLight(p.textDocument.uri, typed);

    if (!res) return { isIncomplete: false, items: [] };
    // Позиции строк совпадают с исходным текстом (completeForCompletion только
    // дописывает конец строк), поэтому искать приёмник и префикс надёжнее по
    // исходнику: дописанные ` Неопределено;` не должны попадать в лексему
    // (`Неопредел|ено` вместо пустого префикса — молчаливые нули подсказок).
    const offset = positionToOffset(doc.text, p.position);

    const member = memberPrefixAt(doc.text, offset);
    if (!member) {
      // `Чис|` — набирается имя переменной/функции: подсказываем локальные
      // переменные и функции модуля, а также типы (если набирается имя типа).
      const word = wordPrefixAt(doc.text, offset);
      const names = moduleNames(res.file, offset);
      // Без точки — функции платформы, коллекции метаданных, типы, имена модуля.
      // При пустом префиксе имя модуля дополняем только к «своей» точке
      // (без неё список имён может быть длинным).
      // При пустом префиксе — только процедуры/функции модуля (kind 2/3).
      const local = word.length > 0 ? filterByPrefix(names, word) : names.filter((n) => n.kind === 2 || n.kind === 3);
      return {
        isIncomplete: false,
        items: [...filterByPrefix(globalNames(word), word), ...local],
      };
    }
    // Позиция типа: `Номенклатура: СправочникСсылка.` / `Новый
    // СправочникСсылка.` / `Тип X = СправочникСсылка.` — подсказываем имена
    // объектов метаданных из деклараций (`#1c СправочникСсылка.X = …`).
    // Двоеточие перед именем типа (или `Новый`/`Тип … =`) отличает позицию
    // типа от выражения (`СправочникСсылка.Склады` как значение не бывает).
    if (this.options.decls && this.options.decls.length > 0) {
      const objStart = offset - member.object.length - member.prefix.length - 1;
      const beforeObj = doc.text.slice(0, objStart).replace(/\s+$/, "");
      // `\b` в JS не знает кириллицы (`Новый`), поэтому — граница по
      // началу строки/пробелу/скобке явно.
      if (/(?:[:=]|(?:^|[\s(<,])Новый|[<,])$/u.test(beforeObj)) {
        const items = typeObjectItems(member.object, member.prefix, this.declsIndex());
        if (items.length > 0) return { isIncomplete: false, items };
      }
    }
    // Тип приёмника — из текста (дёшево, без проверки всего модуля):
    // 1) аннотация параметра/переменной (`Числа: Массив<Число>`);
    // 2) `Склад = Менеджер.X.Метод(…)` или `Склад = Функция(…)`;
    // 3) путь менеджера прямо у курсора (`Справочники.Склады.`);
    // 4) наблюдения чекера, если уже готовы (кэш версии); иначе — в фоне.
    let receiverType: T.Type | undefined;
    // Набираемый член уже не найден в объявлении — подсказки дадим по целому
    // типу, даже если имя не пустое (`Склад.ЭтоТочн…` — опечатка).
    let completeKnown = false;
    receiverType = this.memberTypeFromText(res.file, doc.text, offset, member.object);
    if (!receiverType) {
      const refKey = managerRefKeyOf(member.object, typed, offset);
      if (refKey) receiverType = this.metaTypeByPlatformKey(refKey) ?? undefined;
    }
    if (!receiverType || receiverType.kind === "Any" || receiverType.kind === "Unknown") {
      // Исходный текст (а не `typed`): `completeForCompletion` убирает голую
      // точку (`Справочники.` → `Справочники;`), и путь менеджера не находится.
      const byPath = managerPathItems(doc.text, p.position.line, p.position.character, this.declsIndex());
      if (byPath) return { isIncomplete: false, items: filterByPrefix(byPath, member.prefix) };
    }
    if (!receiverType || receiverType.kind === "Any" || receiverType.kind === "Unknown") {
      const observed = this.cachedObservation(doc.uri, typed, offset, member.object);
      if (observed && observed.kind !== "Any" && observed.kind !== "Unknown") {
        completeKnown = true;
        receiverType = observed;
      }
    }
    if (!receiverType || receiverType.kind === "Any" || receiverType.kind === "Unknown") {
      // Лёгкий проход по самому тексту: `Строка` в `Для Каждого … Из` и
      // прочие локальные переменные, которые дёшево выводит чекер.
      const lightObs = this.lightObservations(res);
      for (const o of lightObs) {
        if (!observationIsName(typed, o.span, member.object)) continue;
        if (o.type.kind === "Any" || o.type.kind === "Unknown") continue;
        completeKnown = true;
        receiverType = o.type;
      }
    }
    if (!receiverType || receiverType.kind === "Any") {
      // Готовых наблюдений нет — считаем в фоне: следующее нажатие ответит
      // мгновенно, а это не ждёт.
      this.warmObservations(doc.uri, doc.version, typed);
    }
    // Имя приёмника не найдено в снапшоте деклараций (например, `ЭтоТочноОпчатка`
    // в `Склад.`: его нет) — не молчим: если тип приёмника известен хоть как
    // объёкт 1С (`СправочникСсылка.X` и т.п.), отдаём полный состав члена —
    // подчёркивание опечатки делает диагностика, подсказки должны работать.
    if (!receiverType && this.options.decls && this.options.decls.length > 0) {
      for (const o of this.cachedObservationAll(doc.uri, typed)) {
        if (!observationIsName(typed, o.span, member.object)) continue;
        if (o.type.kind === "Any" || o.type.kind === "Unknown") continue;
        completeKnown = true;
        receiverType = o.type;
        break;
      }
    }
    if (!receiverType) {
      // Тип не выявлен: показываем, что известно о приёмнике в декларациях,
      // чтобы список не был пустым (`НайтиПоНаименованию`, реквизиты и т.п.).
      const byName = this.anyMetaMembers(member.object, member.prefix);
      if (byName.length > 0) return { isIncomplete: false, items: byName };
      return { isIncomplete: false, items: [] };
    }
    // Ссылка на объект (`СправочникСсылка.X`): дисплейное имя уже есть, но
    // состав реквизитов — в декларациях; для подсказок пустой не годится.
    if (receiverType.kind === "Struct" && receiverType.meta && receiverType.fields.size === 0) {
      const ref = referenceMembers(receiverType.meta.toLowerCase(), this.declsIndex());
      if (ref) {
        const fields = new Map<string, T.StructField>();
        for (const [name, type] of ref) fields.set(name.toLowerCase(), { name, key: name.toLowerCase(), type, optional: false });
        receiverType = { kind: "Struct", fields, meta: receiverType.meta, alias: receiverType.alias };
      }
    }
    if (!receiverType) return { isIncomplete: false, items: [] };
    const members = membersOf(receiverType);
    const matched = filterByPrefix(members, member.prefix);
    // Набот члена не совпал с объявлением (опечатка): полный список лучше
    // пустого — VS Code больше не скрывает подсказки, а ошику подчёркивает
    // диагностика.
    if (matched.length > 0 || completeKnown || member.prefix === "") {
      return { isIncomplete: false, items: matched };
    }
    return { isIncomplete: false, items: members };
  }

  /**
   * Тип приёмника по аннотации в тексте до курсора: `Числа: Массив<Число>`
   * (параметр или локальная переменная). Наблюдения чекера для `Числа.От`
   * не появляются — аннотация есть, выражения нет.
   */
  private memberTypeFromText(
    file: A.SourceFile,
    source: string,
    offset: number,
    object: string,
  ): T.Type | undefined {
    void source;
    void offset;
    const aliases = this.typeAliasesWithMeta();
    let declType: A.TypeExpr | undefined;
    for (const item of file.items) {
      if (item.kind !== "FunctionDecl" && item.kind !== "ProcedureDecl") continue;
      for (const p of item.params) {
        if (p.name.toLowerCase() === object.toLowerCase() && p.type) declType = p.type;
      }
    }
    // Локальные переменные: `Имя: Тип = …` до курсора.
    const visit = (stmts: A.Statement[]): void => {
      for (const s2 of stmts) {
        if (s2.kind === "VarDeclStatement" && s2.name.toLowerCase() === object.toLowerCase() && s2.type) {
          declType = s2.type;
        }
        for (const list of this.childLists(s2)) visit(list);
      }
    };
    for (const item of file.items) {
      if (item.kind === "FunctionDecl" || item.kind === "ProcedureDecl") visit(item.body);
    }
    return declType ? resolveTypeForLsp(declType, aliases) : undefined;
  }

  /**
   * Псевдонимы типов из деклараций: собственные + привязки `#1c` (например
   * `СправочникСсылка.Склады` → тип-структура). Подсказки приёмника должны
   * видеть типы метаданных без полной проверки.
   */
  /** Декларации, разобранные один раз на процесс. */
  private decls(): A.SourceFile[] {
    if (!this.declsFiles) {
      this.declsFiles = [];
      const texts = this.options.decls ?? [];
      const paths = this.options.declsPaths ?? [];
      for (let i = 0; i < texts.length; i++) {
        const path = paths[i];
        const file =
          path && path.endsWith(".tsl") ? parseDeclsFile(path, parseSource).file : parseSource("<decls>", texts[i]!).file;
        this.declsFiles.push(file);
        // Исходное написание объектов (`Склады`) для подписей типов.
        for (const item of file.items) {
          if (item.kind !== "PlatformTypeMap") continue;
          const dot = item.platformName.indexOf(".");
          if (dot > 0) this.platformNames.set(item.platformName.toLowerCase(), item.platformName.slice(dot + 1));
        }
      }
    }
    return this.declsFiles;
  }

  /** Декларации для подсказок: индекс по разобранным файлам, без разбора текста. */
  private declsIndex(): DeclsLike {
    if (this.options.decls && this.options.decls.length > 0) {
      if (!this.declsIndexCache) this.declsIndexCache = new DeclsIndex(this.decls());
      return this.declsIndexCache;
    }
    return [];
  }

  private typeAliasesWithMeta(): Map<string, A.TypeExpr> {
    // Ключ — сами декларации (они не меняются); строим один раз, а не каждое
    // нажатие: склейка 46 тыс. строк в ключ сама по себе стоит секунды.
    const key = String(this.options.decls?.length ?? 0);
    if (this.aliasesCache && this.aliasesCacheKey === key) return this.aliasesCache;
    this.aliasesCacheKey = key;
    const aliases = metadataAliases(this.options.decls ?? [], this.decls());
    this.aliasesCache = aliases;
    return aliases;
  }

  /** Прямые списки узлов-детей (для обхода тел). */
  private childLists(node: A.Node): A.Statement[][] {
    const out: A.Statement[][] = [];
    const rec = node as unknown as Record<string, unknown>;
    if (node.kind === "IfStatement") {
      for (const b of node.branches) out.push(b.body);
      if (node.elseBody) out.push(node.elseBody);
    }
    if (node.kind === "TryStatement") {
      out.push(node.tryBody, node.catchBody);
    }
    for (const [k, v] of Object.entries(rec)) {
      if (k === "span" || k === "branches" || k === "elseBody" || k === "tryBody" || k === "catchBody") continue;
      if (k === "body" && Array.isArray(v)) out.push(v as A.Statement[]);
    }
    return out;
  }


  /**
   * Тип `СправочникСсылка.X` из фона: параметр с таким именем есть в
   * объединённом модуле (с декларациями), но лёгкий проход его не видит.
   */
  private metaTypeOfReceiver(name: string): T.Type | undefined {
    if (!this.options.decls || this.options.decls.length === 0) return undefined;
    for (const text of this.options.decls) {
      const decls = parseSource("<decls>", text).file;
      for (const item of decls.items) {
        if (item.kind !== "PlatformTypeMap") continue;
        if (item.aliasName.toLowerCase() !== name.toLowerCase()) continue;
        // Найден `#1c … = <имя>` — не параметр, а имя типа; пропускаем.
      }
    }
    return undefined;
  }

  /** Тип параметра по его имени (по объявлению метода). */
  private paramType(file: A.SourceFile, name: string): T.Type | undefined {
    for (const item of file.items) {
      if (item.kind !== "FunctionDecl" && item.kind !== "ProcedureDecl") continue;
      for (const p of item.params) {
        if (p.name.toLowerCase() === name.toLowerCase() && p.type) return resolveTypeForLsp(p.type);
      }
    }
    return undefined;
  }

  /** Наблюдения чекера: тип каждого выражения (`Числа` → `Массив<Число>`). */
  /** Наблюдения лёгкого прохода (без деклараций), кешируются по версии. */
  private lightObservations(res: CheckedDoc): { span: Span; type: T.Type }[] {
    const key = `lightObs:${res.uri}`;
    const cached = this.lightObsCache.get(key);
    if (cached && cached.version === res.version) return cached.list;
    const list = collectObservations(res.checked, {
      strict: this.options.strict,
      moduleName: res.module,
    });
    this.lightObsCache.set(key, { version: res.version, list });
    return list;
  }

  /**
   * Наблюдения чекера по документу (совмещённый с декларациями модуль).
   * Берутся только из кеша: сами не считаются — это ~8 с на УТ.
   */
  private cachedObservation(
    uri: string,
    text: string,
    offset: number,
    name: string,
  ): T.Type | null {
    const entry = this.observationsCache.get(uri);
    if (!entry) return null;
    return observationOf(entry.list, text, offset, name);
  }

  /** Посчитать наблюдения в фоне (один раз на версию документа). */
  private warmObservations(uri: string, version: number, text: string): void {
    if (!this.options.decls || this.options.decls.length === 0) return;
    const done = this.observationsCache.get(uri);
    if (done && done.version === version) return;
    const key = `${uri}@${version}`;
    if (this.backgroundObs.has(key)) return;
    this.backgroundObs.add(key);
    setTimeout(() => {
      try {
        const doc = this.docs.get(uri);
        if (!doc || doc.version !== version) return;
        const light = this.cachedLight(uri, text);
        if (!light) return;
        const merged = this.mergedFileWithDecls(text, light);
        if (!merged) return;
        const list = collectObservations(merged, {
          strict: this.options.strict,
          compat: this.options.compat,
          moduleName: light.module,
          queryColumns: this.options.queryColumns,
        });
        this.observationsCache.set(uri, { version, list });
      } finally {
        this.backgroundObs.delete(key);
      }
    }, 0);
  }

  private observationsFor(res: {
    file: A.SourceFile;
    checked: A.SourceFile;
    module: string;
  }): { span: Span; type: T.Type }[] {
    return collectObservations(res.checked, {
      strict: this.options.strict,
      moduleName: res.module,
      queryColumns: this.options.queryColumns,
    });
  }

  // ===== hover =====

  private hover(params: unknown): unknown {
    const p = params as { textDocument: { uri: string }; position: LspPosition };
    const doc = this.docs.get(p.textDocument.uri);
    if (!doc) return null;
    // Наведение — по исходному тексту документа (без дополнения строки:
    // иначе позиция съезжает и имя определяется не то).
    const res = this.cachedLight(p.textDocument.uri);
    if (!res) return null;
    const text = doc.text;
    const offset = positionToOffset(text, p.position);

    // 1) Тип, который вывел чекер (с декларациями — в фоне): для
    // `Склад = ПроверитьСклад(…)` это `СправочникСсылка.Склады`.
    const info = this.typeAt(text, offset, res);
    if (info) {
      return {
        contents: { kind: "markdown", value: `**${info.text}**: \`${info.type}\`` },
        range: spanToRange(info.span),
      };
    }

    // 1б) Кеш наблюдений версии не готов — прогреваем сейчас (с этой версии
    // документа), чтобы второе наведение было мгновенным.
    this.warmObservations(doc.uri, doc.version, doc.text);

    // 2) По имени: аннотация параметра/переменной, функция модуля.
    //    `СтрокаТаблицыЗначений` из наблюдений чекера (с колонками из
    //    `Колонки.Добавить`) точнее, чем «без колонок» из legacy-инференса:
    //    показываем подробный тип, если он есть в наблюдениях.
    const legacy = inferTypeAt(res.file, offset);
    if (legacy) {
      let type = legacy.type;
      if (legacy.type === "СтрокаТаблицыЗначений") {
        const withCols = this.typeAt(text, offset, res);
        if (withCols) type = withCols.type;
      }
      return {
        contents: { kind: "markdown", value: `**${legacy.name}**: \`${type}\`` },
        range: spanToRange(legacy.span),
      };
    }

    // 3) По подсказкам: переменная, принимающая возврат менеджера или
    // функции, — тип ссылки (см. `managerPathItems`).
    const name = identifierAt(text, offset);
    if (name) {
      const type = this.receiverTypeForHover(name, text, offset, res);
      if (type) {
        return { contents: { kind: "markdown", value: `**${name}**: \`${T.typeToString(type)}\`` } };
      }
    }
    return null;
  }

  /**
   * Тип выражения под курсором по наблюдениям чекера: подтверждённый
   * (не `Любой`) тип самого узкого выражения, содержащего позицию.
   */
  private typeAt(
    text: string,
    offset: number,
    res: CheckedDoc,
  ): { text: string; type: string; span: Span } | null {
    // 1) Готовые наблюдения (кеш версии) и лёгкий проход — дёшево.
    const observations = this.cachedObservationAll(res.uri, text);
    // 2) Нет кеша — только лёгкий модуль, без деклараций: быстро, но без
    //    типов конфигурации (они появятся на втором наведении).
    const light = collectObservations(res.checked, {
      strict: this.options.strict,
      compat: this.options.compat,
      moduleName: res.module,
      queryColumns: this.options.queryColumns,
    });
    observations.push(...light);

    // Тип из текста (менеджер/функция/параметр) — на уровне имени и приоритетно.
    const name0 = identifierAt(text, offset);
    const fromText = name0 ? this.typeFromText(name0, text, offset) : null;
    if (fromText) {
      return {
        text: name0!,
        type: T.typeToString(this.withMetaDisplayType(fromText)),
        span: identifierOffsetRange(text, offset) ?? { file: "", start: { line: 1, column: 1, offset }, end: { line: 1, column: 1, offset } },
      };
    }
    let best: { span: Span; type: T.Type } | null = null;
    for (const o of observations) {
      if (offset < o.span.start.offset || offset > o.span.end.offset) continue;
      if (o.type.kind === "Any" || o.type.kind === "Unknown") continue;
      // `Неопределено`/`Null` на самой строке — не тип переменной: наблюдение
      // на `Сообщить(Склад.Наименование)` целиком её перекрывает.
      // `Неопределено`/`Null` наблюдения на весь вызов — это результат
      // вызова (`Сообщить(…)`), а не тип имени под курсором: пропускаем,
      // чтобы не перекрывать наблюдение самого имени.
      const obsText = text.slice(o.span.start.offset, o.span.end.offset);
      if ((o.type.kind === "Undefined" || o.type.kind === "Null") && /[()]/.test(obsText)) continue;
      const size = o.span.end.offset - o.span.start.offset;
      if (!best || size < best.span.end.offset - best.span.start.offset) best = o;
    }
    if (!best) {
      // Нет данных — считаем в фоне, а пока тип из текста (менеджер/функция).
      // Для члена (`Склад.Наименование`) — член типа приёмника.
      const memberHint = this.memberTypeFromTextAt(text, offset);
      if (memberHint) {
        return {
          text: identifierAt(text, offset)!,
          type: T.typeToString(this.withMetaDisplayType(memberHint)),
          span: identifierOffsetRange(text, offset)!,
        };
      }
      this.warmObservations(res.uri, res.version, text);
      const nm = identifierAt(text, offset);
      const fallback = nm ? this.typeFromText(nm, text, offset) : null;
      if (fallback) {
        return {
          text: identifierAt(text, offset)!,
          type: T.typeToString(this.withMetaDisplayType(fallback)),
          span: identifierOffsetRange(text, offset) ?? { file: "", start: { line: 1, column: 1, offset }, end: { line: 1, column: 1, offset } },
        };
      }
      return null;
    }
    const identifier = identifierAt(text, offset);
    const word = identifier ? identifierOffsetRange(text, offset) : null;
    const type = best.type.kind === "Struct" && best.type.meta ? this.withMetaDisplay(best.type) : best.type;
    return {
      text: identifier ?? text.slice(best.span.start.offset, best.span.end.offset),
      type: T.typeToString(type),
      span: word ?? best.span,
    };
  }

  /** Все наблюдения из кеша (плюс — ничего: без перепроверки модуля). */
  /**
   * Члены всех типов метаданных из деклараций, где есть имя `prefix`
   * (без учёта регистра). Нужен как последний шанс подсказок, когда тип
   * приёмника не выявлен: лучше платформенный состав объекта, чем пусто.
   */
  /**
   * Члены типов 1С, где есть имя `prefix` (без учёта регистра). Последний
   * шанс подсказок, когда тип приёмника не выявлен: лучше платформенный
   * состав объекта, чем пустой список.
   */
  private anyMetaMembers(receiver: string, prefix: string): CompletionItem[] {
    if (prefix.length < 2) return [];
    const want = prefix.toLowerCase();
    const key = `${receiver.toLowerCase()}|${want}`;
    const cached = this.anyMembersCache.get(key);
    if (cached) return cached;
    const texts = this.declsIndex();
    const out: CompletionItem[] = [];
    const seen = new Set<string>();
    const add = (members: Map<string, T.Type>): void => {
      for (const [name, type] of members) {
        if (!name.toLowerCase().startsWith(want) || seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        out.push({ label: name, kind: type.kind === "Function" ? 2 : 5, detail: T.typeToString(type) });
      }
    };
    // Сначала — только приёмники, чей тип подходит по написанию, затем все.
    const typed = this.typingCandidates(receiver);
    for (const k of typed) {
      const ref = referenceMembers(k, texts);
      if (ref) add(ref);
    }
    if (out.length === 0) {
      for (const k of this.declaredPlatformKeys()) {
        const ref = referenceMembers(k, texts) ?? managerMembers(k, texts);
        if (ref) add(ref);
      }
    }
    this.anyMembersCache.set(key, out);
    return out;
  }

  /** Платформенные ключи из `#1c <путь> = <псевдоним>` (в нижнем регистре). */
  private declaredPlatformKeys(): string[] {
    const cached = this.platformKeysCache;
    if (cached) return cached;
    const keys = this.options.decls && this.options.decls.length > 0 ? (this.declsIndex() as DeclsIndex).platformKeys() : [];
    this.platformKeysCache = keys;
    return keys;
  }

  /** Ключи типов, вероятных для приёмника по написанию (`Скл` → `склады`). */
  private typingCandidates(receiver: string): string[] {
    const r = receiver.toLowerCase();
    const out: string[] = [];
    for (const k of this.declaredPlatformKeys()) {
      const obj = k.split(".").pop() ?? "";
      if (obj.length === 0) continue;
      // `Склад` и `Склады` — общий корень; `Скл` — только начало.
      if (obj.startsWith(r) || r.startsWith(obj) || k.endsWith("." + r)) out.push(k);
      else if (obj.length > 4 && (obj.startsWith(r.slice(0, 3)) || r.startsWith(obj.slice(0, 4)))) out.push(k);
    }
    return out;
  }

  private cachedObservationAll(uri: string, text: string): { span: Span; type: T.Type }[] {
    const entry = this.observationsCache.get(uri);
    if (!entry) return [];
    return entry.list.filter((o) => o.span.start.offset < text.length);
  }

  /** Текущий модуль с декларациями (типы модуля — первыми). */
  private mergedFileWithDecls(text: string, res: CheckedDoc): A.SourceFile | null {
    if (!this.options.decls || this.options.decls.length === 0) return null;
    const items: A.SourceFile["items"] = [];
    items.push(...res.file.items.filter((i) => i.kind === "TypeAliasDecl" || i.kind === "PlatformTypeMap"));
    for (const declFile of this.decls()) items.push(...declFile.items);
    items.push(...res.file.items.filter((i) => i.kind !== "TypeAliasDecl" && i.kind !== "PlatformTypeMap"));
    return { kind: "SourceFile", file: res.file.file, items, span: res.file.span };
  }

  /**
   * Написание типа метаданных в виде 1С: для привязки `#1c` — имя объекта
   * из деклараций (`СправочникСсылка.Склады`), иначе — префикс по таблице.
   */
  private displayMeta(type: T.Type): T.Type {
    return type.kind === "Struct" && type.meta ? this.withMetaDisplay(type) : type;
  }

  /** Тип по привязке `#1c <ключ>` из деклараций (`СправочникСсылка.Склады`). */
  private metaTypeByPlatformKey(key: string): T.Type | null {
    const aliases = this.typeAliasesWithMeta();
    for (const declFile of this.decls()) {
      for (const item of declFile.items) {
        if (item.kind !== "PlatformTypeMap") continue;
        if (item.platformName.toLowerCase() !== key.toLowerCase()) continue;
        const body = aliases.get(item.aliasName.toLowerCase());
        if (!body) return null;
        const type = resolveTypeForLsp(body, aliases);
        // Подпись: `СправочникСсылка.X` по привязке (с исходным написанием).
        if (type.kind === "Struct") {
          return this.withMetaDisplay({ ...type, meta: item.platformName.toLowerCase() });
        }
        return type;
      }
    }
    return null;
  }

  /**
   * Тип переменной/параметра по тексту: аннотация, а затем путь менеджера
   * в присваивании (`Склад = Справочники.X.Метод(…)` / `Склад = Функция(…)`)
   * или привязка `#1c` по имени (`Н: СправочникСсылка.Склады`).
   */
  private typeFromText(name: string, text: string, offset: number): T.Type | null {
    const fromDecl = this.memberTypeFromTextText(text, offset, name);
    if (fromDecl && fromDecl.kind !== "Any") return fromDecl;
    // `Склад = Функция(…)` — возврат функции: её заголовок (`): Тип`) или
    // тело функции в этом же файле.
    const call = assignedCallOf(name, text);
    if (call && !call.includes(".")) {
      const annotated = functionReturnAnnotation(text, call);
      if (annotated) {
        const type = this.textTypeExpr(annotated);
        return type ? resolveTypeForLsp(type, this.typeAliasesWithMeta()) : null;
      }
    }
    const key = managerRefKeyOf(name, text, offset);
    if (key) {
      const ref = this.metaTypeByPlatformKey(key);
      if (ref) return ref.kind === "Struct" ? this.withMetaDisplay(ref) : ref;
    }
    return null;
  }

  /**
   * Тип члена (`Наименование` в `Склад.Наименование`): по тексту —
   * тип приёмника × реквизит. `null` — если не член или тип не найден.
   */
  private memberTypeFromTextAt(text: string, offset: number): T.Type | null {
    const name = identifierAt(text, offset);
    if (!name) return null;
    const before = text.slice(0, offset);
    const dot = before.lastIndexOf(".");
    if (dot < 0) return null;
    if (!/[A-Za-zА-Яа-яЁё0-9_]/u.test(before[dot - 1] ?? "")) return null;
    let start = dot;
    while (start > 0 && /[A-Za-zА-Яа-яЁё0-9_]/u.test(before[start - 1]!)) start--;
    const receiver = before.slice(start, dot);
    if (!receiver) return null;
    const receiverType = this.typeFromText(receiver, text, offset);
    if (!receiverType || receiverType.kind !== "Struct") return null;
    const field = receiverType.fields.get(name.toLowerCase());
    return field ? (field.optional ? T.union([field.type, T.UNDEFINED]) : field.type) : null;
  }

  /** Аннотация имени в тексте (`П: СправочникСсылка.X`, `Х: Т = …`). */
  private memberTypeFromTextText(text: string, offset: number, name: string): T.Type | null {
    const before = text.slice(0, offset);
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Аннотация без `(`: параметр/переменная, а не возврат функции
    // (`Функция Ф(Имя: Строка)` не должен сделать `Имя` строкой-типом).
    const ann = new RegExp(`(?:^|[\\n;])\\s*${esc}\\s*:\\s*([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_.]*(?:<[^>]*>)?)`, "giu");
    let found: string | null = null;
    for (let m = ann.exec(before); m; m = ann.exec(before)) found = m[1]!;
    if (!found) return null;
    const type = this.textTypeExpr(found);
    return type ? resolveTypeForLsp(type, this.typeAliasesWithMeta()) : null;
  }

  /** Текст типа (`СправочникСсылка.Склады`, `Массив<Число>`) → `TypeExpr`. */
  private textTypeExpr(text: string): A.TypeExpr | null {
    const span: Span = { file: "<text>", start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: 1, offset: 0 } };
    const generic = /^([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)<(.+)>$/u.exec(text.trim());
    if (generic) {
      const args = generic[2]!.split(",").map((a) => this.textTypeExpr(a.trim()));
      if (args.some((a) => a === null)) return null;
      return {
        kind: "GenericType",
        name: { kind: "NamedType", parts: [generic[1]!], span },
        args: args as A.TypeExpr[],
        span,
      };
    }
    const parts = text.trim().split(".");
    if (parts.some((p) => !/^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/u.test(p))) return null;
    return { kind: "NamedType", parts, span };
  }

  /**
   * Тип приёмника `name` для hover, когда чекер вернул `Любой`: ссылка из
   * менеджера (`Склад = Справочники.X.Метод(…)`) или из тела функции, чей
   * возврат — менеджер. `null` — не нашли.
   */
  private receiverTypeForHover(name: string, text: string, offset: number, res: CheckedDoc): T.Type | null {
    // Ветка «возврат менеджера/функции» — когда `name` присваивается
    // (`Склад = …`). Параметр `Н: СправочникСсылка.Склады` сюда не попадает.
    void res;
    const key = managerRefKeyOf(name, text, offset);
    if (key) {
      const type = this.metaTypeByPlatformKey(key);
      if (type) return type;
    }
    return null;
  }

  /** Структура метаданных с подписью в написании 1С (`СправочникСсылка.Склады`). */
  private withMetaDisplayType(type: T.Type): T.Type {
    return type.kind === "Struct" && type.meta ? this.withMetaDisplay(type) : type;
  }

  private withMetaDisplay(type: T.StructType): T.StructType {
    const meta = type.meta ?? "";
    const dot = meta.indexOf(".");
    if (dot < 0) return type;
    const prefix = META_DISPLAY.get(meta.slice(0, dot).toLowerCase()) ?? meta.slice(0, dot);
    // Имя объекта: для привязки — исходное написание (`Склады`), но если
    // привязка составная (реквизит ссылается на менеджер), берём ключ.
    const object = this.platformNames.get(meta.toLowerCase()) ?? type.metaObject ?? meta.slice(dot + 1);
    return { ...type, meta: `${prefix}.${object}`, metaObject: object };
  }

  /** Тип под курсором с учётом выведенных колонок запросов. */
  private queryTypeHint(
    res: { file: A.SourceFile; module: string },
    source: string,
    offset: number,
  ): ReturnType<typeof typeAtOffset> {
    const qc = this.options.queryColumns;
    if (!qc) return null;
    const observations = collectObservations(res.file, {
      strict: this.options.strict,
      moduleName: res.module,
      queryColumns: qc,
    });
    return typeAtOffset(source, observations, offset);
  }

  // ===== code actions: типы запросов =====

  private codeActions(params: unknown): unknown {
    const p = params as { textDocument: { uri: string } };
    if (!this.options.queryColumns) return [];
    const res = this.cachedCheck(p.textDocument.uri);
    const doc = this.docs.get(p.textDocument.uri);
    if (!res || !doc) return [];
    const checker = this.queryChecker(res.module);
    if (!checker) return [];
    const queries = checker.scanQueries(res.file);
    if (queries.length === 0) return [];
    // Уже объявленные псевдонимы типов — не дублируем.
    const existing = new Set<string>();
    for (const item of res.file.items) {
      if (item.kind === "TypeAliasDecl") existing.add(item.name.toLowerCase());
    }
    const edits = queryTypeDeclarations(queries, moduleNameOf(uriToPath(p.textDocument.uri)), existing);
    return edits.map((e) => ({
      title: e.title,
      kind: "quickfix",
      edit: {
        changes: {
          [p.textDocument.uri]: [
            {
              range: {
                start: { line: e.line, character: e.character },
                end: { line: e.line, character: e.character },
              },
              newText: e.text,
            },
          ],
        },
      },
    }));
  }

  // ===== definition =====

  private definition(params: unknown): unknown {
    const p = params as { textDocument: { uri: string }; position: LspPosition };
    const res = this.cachedCheck(p.textDocument.uri);
    const doc = this.docs.get(p.textDocument.uri);
    if (!res || !doc) return null;
    const offset = positionToOffset(doc.text, p.position);
    const name = identifierAt(doc.text, offset);
    if (!name) return null;
    const decl = findDeclaration(res.file, name);
    if (!decl) return null;
    return { uri: p.textDocument.uri, range: spanToRange(decl) };
  }

  // ===== helpers =====

  private reply(id: number | string | undefined, result: unknown): void {
    if (id === undefined) return;
    this.conn.send({ jsonrpc: "2.0", id, result } as JsonRpcResponse);
  }

  private fail(id: number | string, code: number, message: string): void {
    this.conn.send({ jsonrpc: "2.0", id, error: { code, message } });
  }
}

/** Имя модуля для меток запросов: последний сегмент пути без расширения. */
/** Файл сам — декларации (не модуль): его ошибки не показываем. */
function isDeclsPath(path: string): boolean {
  return /(^|[\\/])decls\.tsl$/i.test(path);
}

function moduleNameOf(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.[^.]+$/, "");
}

export function uriToPath(uri: string): string {
  if (!uri.startsWith(URI_SCHEME)) return uri;
  // `file:///C:/path` → `/C:/path`: на Windows убираем ведущий слэш перед
  // диском (VS Code шлёт `file:///c%3A/…` — диск может быть в нижнем регистре
  // и URL-закодирован). UNC: `file://server/share/…` → `\\server\share\…`.
  let p = uri.slice(URI_SCHEME.length); // после `file:`
  // `//` (authority) — отрезаем, если пустой (`file:///…` → `/…`), иначе UNC.
  let authority = "";
  if (p.startsWith("//")) {
    const rest = p.slice(2);
    const slash = rest.indexOf("/");
    authority = slash >= 0 ? rest.slice(0, slash) : rest;
    p = slash >= 0 ? rest.slice(slash) : "";
  }
  try {
    p = decodeURIComponent(p);
    authority = decodeURIComponent(authority);
  } catch {
    /* keep raw */
  }
  if (authority) return `\\\\${authority}${p.replace(/\//g, "\\")}`;
  // Windows-диск: `/C:/...` или `C:/...` → `C:/...` (регистр диска сохраняем).
  const drive = /^\/([A-Za-z]):(\/.*)?$/.exec(p);
  if (drive) p = `${drive[1]}:${drive[2] ?? ""}`;
  return p;
}

/**
 * Дополнить строку с курсором до синтаксически завершённого выражения,
 * чтобы разбор не падал на `Числа.` (недописанный член): после строки
 * дописываем `Неопределено;`, а если незаконченный литерал — ничего.
 */
function completeForCompletion(text: string, line: number, char: number): string {
  const lines = text.split("\n");
  const current = lines[line] ?? "";
  // Литерал/комментарий незакончен — не трогаем: подставили бы код внутрь
  // строки и получили ещё худший разбор.
  const prefix = current.slice(0, char);
  const quotes = (prefix.match(/"/g) ?? []).length;
  if (quotes % 2 === 1 || prefix.trimEnd().endsWith("//")) return text;
  // Строка, обрывающаяся на недописанный член (`Числа.`, `Ключи = ЧХ.`,
  // `Ключи = ЧХ.На`, `Возврат Числа.`), ломает разбор модуля (и теряет
  // объявления после неё). Дописать ` Неопределено;` нельзя — в 1С пробел
  // после точки допустим, и получится член `Неопределено` (`ЧХ.Неопределено`),
  // а для `ЧислоЖоп: 3,` (поле литерала структуры) дописывание вообще
  // разрушает разбор. Поэтому такие строки закрываем `;`, убрав голую
  // точку в конце: `ЧХ.` → `ЧХ;`, `ЧХ.На` → `ЧХ.На;`.
  // Прочие строки (запятые/скобки многострочных выражений) не трогаем.
  const memberBroken = /\.\s*[A-Za-zА-Яа-яЁё0-9_]*\s*$/u;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i] ?? "";
    if (i !== line) {
      const t = l.trimEnd();
      if (t === "" || t.startsWith("//") || t.endsWith(";") || t.endsWith("Тогда") || t.endsWith("Цикл") ||
          /^(Конец|Иначе|Исключение|Процедура|Функция|#|&)/iu.test(t)) {
        continue;
      }
    }
    const trimmed = l.trimEnd();
    if (!memberBroken.test(trimmed)) continue;
    const noDot = /\.\s*$/.test(trimmed) ? trimmed.replace(/\.\s*$/, "") : trimmed;
    lines[i] = l.slice(0, l.indexOf(trimmed)) + noDot + ";";
  }
  return lines.join("\n");
}



/**
 * Тип переменной `name` из наблюдений: ближайшее перед позицией наблюдение
 * на её присваивание/декларацию, если оно не `Любой`.
 */
function observationOf(
  list: { span: Span; type: T.Type }[],
  text: string,
  offset: number,
  name: string,
): T.Type | null {
  let best: T.Type | null = null;
  for (const o of list) {
    if (o.span.start.offset > offset) continue;
    if (!observationIsName(text, o.span, name)) continue;
    if (o.type.kind === "Any" || o.type.kind === "Unknown") continue;
    best = o.type; // наблюдения идут в порядке обхода — последнее до курсора
  }
  return best;
}

/**
 * Наблюдение относится к самому имени `name` (span ровно на имени), а не к
 * выражению, которое с него начинается (`Имя.Метод(…)` → span от имени до
 * конца вызова, тип — результат вызова, напр. `Неопределено`). Иначе такие
 * наблюдения перетирают тип переменной (и в подсказке после `Имя.` тип
 * становится `Неопределено`, членов нет).
 */
function observationIsName(text: string, span: Span, name: string): boolean {
  const start = span.start.offset;
  if (identifierAt(text, start) !== name) return false;
  return span.end.offset === start + name.length;
}

/** Диапазон идентификатора под позицией (для подчёркивания в hover). */
function identifierOffsetRange(text: string, offset: number): Span | null {
  const isIdent = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}_]/u.test(c);
  let start = offset;
  while (start > 0 && isIdent(text[start - 1])) start--;
  let end = offset;
  while (end < text.length && isIdent(text[end])) end++;
  if (start === end) return null;
  const line = text.slice(0, start).split("\n").length;
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  return {
    file: "",
    start: { line, column: start - lineStart + 1, offset: start },
    end: { line, column: end - lineStart + 1, offset: end },
  };
}

/**
 * Ключ привязки `#1c` для типа приёмника по тексту: `Склад = Справочники.X.Метод(…)`
 * → `справочникссылка.x`; `Склад = Функция(…)`, где тело `Функция` возвращает
 * `Справочники.X` → тот же ключ. `null` — не нашли.
 */
function managerRefKeyOf(name: string, text: string, offset: number): string | null {
  const assignments = assignmentsOf(name, text);
  if (assignments.length === 0) return null;
  const callee = assignments[assignments.length - 1]!;
  const parts = callee.split(".");
  const refPrefix = (collection: string): string =>
    collection === "документы" ? "документссылка" : collection === "планыобмена" ? "планобменассылка" : "справочникссылка";
  // `Справочники.X.Метод(` — ссылка на X (`Метод` — имя метода менеджера),
  // кроме `СоздатьЭлемент`/`СоздатьДокумент` — они возвращают объект.
  if (parts.length >= 3) {
    const collection = parts[parts.length - 3]!.toLowerCase();
    const object = parts[parts.length - 2]!;
    const method = parts[parts.length - 1]!.toLowerCase();
    if (["справочники", "документы", "планыобмена"].includes(collection)) {
      const objPrefix =
        method === "создатьдокумент"
          ? "документобъект"
          : method === "создатьэлемент"
            ? collection === "справочники"
              ? "справочникобъект"
              : collection === "документы"
                ? "документобъект"
                : "планобменаобъект"
            : null;
      if (objPrefix) return `${objPrefix}.${object.toLowerCase()}`;
      return `${refPrefix(collection)}.${object.toLowerCase()}`;
    }
  }
  // `Х = Справочники.X` — сама ссылка (`НайтиПоНаименованию` и др. тоже
  // возвращают её). Последнее звено — объект, без метода.
  if (parts.length >= 2) {
    const collection = parts[parts.length - 2]!.toLowerCase();
    if (["справочники", "документы", "планыобмена"].includes(collection)) {
      return `${refPrefix(collection)}.${parts[parts.length - 1]!.toLowerCase()}`;
    }
  }
  if (parts.length !== 1) return null;
  // Функция модуля: тип возврата — из тела (`Возврат Справочники.X…`).
  const body = functionBodyOf(text, parts[0]!);
  const ret = body && /Возврат\s+(Справочники|Документы|ПланыОбмена)\.([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)/iu.exec(body);
  if (!ret) return null;
  const collection = ret[1]!.toLowerCase();
  return `${refPrefix(collection)}.${ret[2]!.toLowerCase()}`;
}

/** Последний вызов в присваиваниях `name = Цепочка(` до позиции. */
function assignedCallOf(name: string, before: string): string | null {
  const calls = assignmentsOf(name, before);
  return calls.length > 0 ? calls[calls.length - 1]! : null;
}

/** Аннотация возврата функции файла: `Функция Ф(…): Тип`. */
function functionReturnAnnotation(text: string, name: string): string | null {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `Функция\\s+${esc}\\s*\\([^)]*\\)\\s*:\\s*([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_.]*(?:<[^>]*>)?)`,
    "iu",
  );
  const m = re.exec(text);
  return m ? m[1]! : null;
}

/**
 * Вызовы в присваиваниях `name = Цепочка(` до позиции — последний актуальный.
 * Построчный поиск: регулярки по многострочному тексту ведут себя
 * непредсказуемо, а присваивание в 1С всегда начинается в начале строки.
 */
function assignmentsOf(name: string, before: string): string[] {
  const out: string[] = [];
  for (const line of before.split("\n")) {
    const text = line.trim();
    const at = text.toLowerCase().indexOf(`${name.toLowerCase()} =`);
    if (at < 0) continue;
    const rest = text.slice(at + name.length + 1).trim();
    if (!rest.startsWith("=")) continue;
    const value = rest.slice(1).trim();
    const m = /^([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_.]*)\s*\(/.exec(value);
    if (m) out.push(m[1]!);
  }
  return out;
}

/** Тело функции `name` из текста модуля (до `КонецФункции`). */
function functionBodyOf(text: string, name: string): string | null {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const start = new RegExp(`(?:^|[\\n])[ \\t]*(?:&[^\\n]+\\n[ \\t]*)*Функция\\s+${esc}\\s*\\(`, "iu").exec(text);
  if (!start) return null;
  const tail = text.slice(start.index);
  const end = /(?:^|[\\n])[ \\t]*КонецФункции/iu.exec(tail);
  return tail.slice(0, end ? end.index : tail.length);
}

function spanToRange(span: Span): LspRange {
  return {
    start: { line: span.start.line - 1, character: span.start.column - 1 },
    end: { line: span.end.line - 1, character: span.end.column - 1 },
  };
}

/** Convert an LSP position (0-based) to an absolute offset. */
export function positionToOffset(text: string, pos: LspPosition): number {
  let line = 0;
  let offset = 0;
  while (line < pos.line) {
    const nl = text.indexOf("\n", offset);
    if (nl < 0) return text.length;
    offset = nl + 1;
    line++;
  }
  return Math.min(offset + pos.character, text.length);
}

/** Identifier at/near the offset (letters/digits/underscore). */
/** Идентификатор, который набирается перед курсором (`Чис|` → `Чис`). */
export function identifierPrefixAt(text: string, offset: number): string {
  const m = /[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/.exec(text.slice(0, offset));
  return m ? m[0] : "";
}

export function identifierAt(text: string, offset: number): string | null {
  const isIdent = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}_]/u.test(c);
  let start = offset;
  while (start > 0 && isIdent(text[start - 1])) start--;
  let end = offset;
  while (end < text.length && isIdent(text[end])) end++;
  return start < end ? text.slice(start, end) : null;
}

function findDeclaration(file: A.SourceFile, name: string): Span | null {
  const key = name.toLowerCase();
  let found: Span | null = null;
  const visit = (node: unknown): void => {
    if (found || !node || typeof node !== "object") return;
    const n = node as Record<string, unknown>;
    const kind = n["kind"];
    if (kind === "FunctionDecl" || kind === "ProcedureDecl") {
      if (typeof n["name"] === "string" && (n["name"] as string).toLowerCase() === key) {
        found = n["span"] as Span;
        return;
      }
    }
    if (kind === "VarDeclStatement" || kind === "Param") {
      if (typeof n["name"] === "string" && (n["name"] as string).toLowerCase() === key) {
        found = n["span"] as Span;
        return;
      }
    }
    if (kind === "LegacyVarDecl" && Array.isArray(n["names"])) {
      if ((n["names"] as string[]).some((x) => x.toLowerCase() === key)) {
        found = n["span"] as Span;
        return;
      }
    }
    for (const value of Object.values(n)) {
      if (Array.isArray(value)) for (const v of value) visit(v);
      else if (value && typeof value === "object") visit(value);
    }
  };
  visit(file);
  return found;
}
