// Type-checker for Typed BSL (MVP, spec v3).

import type * as A from "../ast/nodes.js";
import type { Span } from "../ast/span.js";
import type { ColumnType, ResultColumn } from "../tooling/query.js";
import { DiagnosticBag } from "../diagnostics.js";
import { KEYWORDS } from "../lexer/token.js";
import * as T from "../types/types.js";
import { GLOBALS, methodsFor, resolveTypeName, collectionName, isPropertySig, type MethodSig } from "./platform.js";
import { PLATFORM_ENUMS } from "./platform-methods-data.js";
import { newObjectType, isOpenObject } from "./platform-objects.js";
import {
  cloneState,
  makeState,
  mergeStates,
  type FlowState,
} from "./flow.js";

interface Binding {
  name: string;
  type: T.Type;
  /** Assigned, or declared by a parameter / `Перем` (may be used). */
  initialized: boolean;
}

/** Аргументы вне допустимого диапазона (обязательных … максимум). */
function argsOutOfRange(n: number, proc: RoutineInfo): boolean {
  return n < proc.minParams || n > proc.maxParams;
}

/** Обязательные (до первого `=`) и максимум (учёт `*`) параметры 1С. */
function paramBounds(params: A.Param[]): { min: number; max: number } {
  let min = params.length;
  let max = params.length;
  for (let i = 0; i < params.length; i++) {
    const p = params[i]!;
    if (p.name === "*") return { min, max: Number.MAX_SAFE_INTEGER };
    if (p.defaultValue !== null && min === params.length) min = i;
  }
  return { min, max };
}

interface RoutineInfo {
  name: string;
  params: T.Type[];
  /** Сколько аргументов обязательны (до первого параметра с умолчанием). */
  minParams: number;
  /** Максимум аргументов с учётом `*`-параметра (иначе = params.length). */
  maxParams: number;
  /** `undefined` when the routine is a procedure (no return value). */
  returnType: T.Type | undefined;
  isFunction: boolean;
  typeParams: string[];
  span: Span;
  /** Declaration node, kept for lazy return-type inference. */
  decl?: A.FunctionDecl | A.ProcedureDecl;
  /** True while lazily inferring the return type (cycle guard). */
  inferring?: boolean;
}

export type ReturnCheckPolicy = "off" | "warn" | "error";

export interface CheckOptions {
  strict: boolean;
  /**
   * Режим совместимости с обычным 1С (до 8.3.9): нет строгой типизации
   * операторов (`"a" + 1`, `Не X` для не-булева — легально), несовпадения
   * типов — предупреждения, а не ошибки.
   */
  compat?: boolean;
  /** Имя модуля для меток запросов (`<Модуль>.<Строка>`); по умолчанию путь файла. */
  moduleName?: string;
  /**
   * Разбор текста запроса в колонки с типами: если передан, чекер выводит
   * типы колонок из литералов `Запрос.Текст = "ВЫБРАТЬ …"` (LSP/playground).
   */
  queryColumns?: (text: string) => { columns: ResultColumn[] };
  /**
   * Policy for functions that do not return a value on every path.
   * Defaults to "warn"; `strict` raises it to "error" unless set explicitly.
   */
  returnCheck?: ReturnCheckPolicy;
  /**
   * Called for every expression node with its inferred type. The type is the
   * *effective* one at that point (post-narrowing, post-substitution), so it
   * is what an editor should show on hover.
   */
  onType?: (span: Span, type: T.Type) => void;
}

/** Запрос модуля с известными колонками — для генерации меток редактором. */
export interface QueryWithTypes {
  /** Текст литерала при `Запрос.Текст = "ВЫБРАТЬ …"`. */
  text: string;
  /** Переменная запроса (`Запрос` в `Запрос.Текст = …`). */
  queryVar: string;
  columns: ResultColumn[];
  span: Span;
}

/**
 * Стандартные методы менеджера объекта: возврат `"self"` — ссылка на этот
 * же объект (`НайтиПоНаименованию` → `СправочникСсылка.X`).
 */
const STANDARD_MANAGER_METHODS: [string, { params: T.Type[] | null; returnType: T.Type | "self" | "object" }][] = [
  ["найтипокоду", { params: [T.STRING], returnType: "self" }],
  ["найтипонаименованию", { params: [T.STRING, T.BOOLEAN], returnType: "self" }],
  ["найтипокодуинаименованию", { params: [T.STRING, T.STRING], returnType: "self" }],
  ["найтипореквизиту", { params: [T.STRING, T.ANY], returnType: "self" }],
  // `Справочники.X.СоздатьЭлемент()` / `Документы.X.СоздатьДокумент()` возвращают
  // объект (`СправочникОбъект.X` / `ДокументОбъект.X`), а не ссылку.
  ["создатьэлемент", { params: null, returnType: "object" }],
  ["создатьдокумент", { params: null, returnType: "object" }],
  ["создатьгруппу", { params: null, returnType: "self" }],
  ["получитьссылку", { params: null, returnType: "self" }],
  ["пустаяссылка", { params: null, returnType: "self" }],
  ["предопределенный", { params: null, returnType: "self" }],
];

/** Минимальный запас на случай отсутствия сгенерированных данных платформы. */
const BUILTIN_ENUMS_FALLBACK: Record<string, { name: string; values: string[] }> = {
  видграницы: { name: "ВидГраницы", values: ["Включая", "Исключая"] },
};

/**
 * Встроенные перечисления платформы (не из деклараций конфигурации):
 * `ВидГраницы.Включая`, `ВидГраницы.Исключая`, `РежимЗаписиДокумента.Запись`,
 * `ВидСравнения.Равно`, … — из синтакс-помощника (`PLATFORM_ENUMS`).
 */
const BUILTIN_ENUMS: Record<string, { name: string; values: string[] }> = (() => {
  const out: Record<string, { name: string; values: string[] }> = { ...BUILTIN_ENUMS_FALLBACK };
  for (const [name, info] of Object.entries(PLATFORM_ENUMS)) {
    out[name.toLowerCase()] = { name, values: info.values };
  }
  return out;
})();

/** Тип значения встроенного перечисления (`ВидГраницы` в аннотациях). */
function builtinEnumValueType(key: string): T.StructType | null {
  const e = BUILTIN_ENUMS[key.toLowerCase()];
  if (!e) return null;
  const fields = new Map<string, T.StructField>([
    ["имя", { name: "Имя", key: "имя", type: T.STRING, optional: false }],
    ["наименование", { name: "Наименование", key: "наименование", type: T.STRING, optional: false }],
    ["представление", { name: "Представление", key: "представление", type: T.STRING, optional: false }],
  ]);
  return { kind: "Struct", fields, meta: e.name };
}

/** Встроенное перечисление: `ВидГраницы.Включая` (поля — значения перечисления). */
function builtinEnumType(key: string): T.StructType | null {
  const e = BUILTIN_ENUMS[key.toLowerCase()];
  if (!e) return null;
  const valueType = builtinEnumValueType(key)!;
  const fields = new Map<string, T.StructField>();
  const enumType: T.StructType = { kind: "Struct", fields, meta: e.name };
  for (const v of e.values) fields.set(v.toLowerCase(), { name: v, key: v.toLowerCase(), type: valueType, optional: false });
  return enumType;
}

/**
 * `valueType` — уточнение (частный случай) `oldType`: список типов тот же
 * (`Соответствие` → `Соответствие<K, V>`, `Массив` → `Массив<T>`,
 * `Структура` → `Структура<{…}>`), т.е. повторное присваивание сужает
 * известный тип переменной, а не расширяет.
 */
function isRetypeNarrowing(valueType: T.Type, oldType: T.Type): boolean {
  if (valueType === oldType) return false;
  if (T.equalTypes(valueType, oldType)) return false;
  if (oldType.kind === "Any" || oldType.kind === "Unknown" || oldType.kind === "Union") return false;
  if (valueType.kind === "Any" || valueType.kind === "Unknown" || valueType.kind === "Union") return false;
  // Массив/Соответствие/ТаблицаЗначений без параметров → с параметрами.
  if (oldType.kind === "Collection" && valueType.kind === "Generic") {
    return oldType.name.toLowerCase() === valueType.name.toLowerCase();
  }
  // ТаблицаЗначений (Collection) ↔ QueryResult «ТаблицаЗначений» с колонками.
  if (oldType.kind === "Collection" && valueType.kind === "QueryResult") {
    return oldType.name.toLowerCase() === valueType.name.toLowerCase();
  }
  if (oldType.kind === "Collection" && valueType.kind === "Collection") {
    if (oldType.name.toLowerCase() !== valueType.name.toLowerCase()) return false;
    // Без колонок → с колонками (ТаблицаЗначений<{…}>).
    return !oldType.columns && !!valueType.columns;
  }
  // Пустая/открытая Структура → с известными полями (метаданные/литерал).
  if (oldType.kind === "Struct" && valueType.kind === "Struct") {
    return oldType.meta === undefined && valueType.meta === undefined
      ? oldType.fields.size === 0 && valueType.fields.size > 0
      : oldType.meta !== undefined && valueType.meta === oldType.meta && oldType.fields.size === 0 && valueType.fields.size > 0;
  }
  return false;
}

/** Ссылочные типы 1С без объекта: `ДокументСсылка`, `СправочникСсылка`, … */
const REF_TYPE_PREFIXES = new Set([
  "справочникссылка",
  "документссылка",
  "планобменассылка",
  "планвидовхарактеристикссылка",
  "бизнеспроцессссылка",
  "задачассылка",
  "перечислениессылка",
]);

export class Checker {
  private readonly scopes: Map<string, Binding>[] = [];
  /**
   * Контекстные типы параметров для лямбд: стек, привязанный к конкретному
   * узлу `ArrowFunctionExpression`. Заполняется при проверке аргумента
   * функционального метода (`Отобразить/Отфильтровать/Свернуть`).
   */
  private readonly lambdaHints = new Map<A.ArrowFunctionExpression, T.Type[]>();
  /** Имена, по которым уже выдано W3090 (чтобы не дублировать). */
  private readonly sawAnyWarning = new Set<string>();
  /** Уже сообщённые неизвестные типы (по позиции), чтобы не дублировать. */
  private readonly reportedUnknownTypes = new Set<string>();
  private readonly routines = new Map<string, RoutineInfo>();
  private currentReturnType: T.Type = T.ANY;
  private currentIsFunction = false;
  /** Active type-parameter environment for the routine being checked. */
  private typeParams = new Map<string, T.TypeParamType>();
  private readonly typeAliases = new Map<string, { decl: A.TypeAliasDecl; params: string[] }>();
  /** Платформенное имя (в нижнем регистре) → имя объявленного типа. */
  private readonly platformTypeMap = new Map<string, string>();
  /**
   * Тип результата выбираемых запросов: `Текст` запроса → колонки.
   * Заполняется из объявлений (`Тип ТекстX = ТекстЗапроса<…>` +
   * `#1c … = ТекстX`) и при бесспорных присваиваниях в переменные.
   */
  private readonly queryTextTypes = new Map<string, T.StructType>();
  /** Переменная (в нижнем регистре) → тип текста запроса, если он известен. */
  private readonly queryTextVars = new Map<string, T.StructType>();
  /** Переменная → колонки её результата (`РезультатЗапроса<…>`). */
  private readonly queryResultVars = new Map<string, T.StructType>();
  /**
   * Запросы этого модуля с известными колонками — для редактора:
   * `tsl queries --types` может дописать их в декларации типами.
   */
  private readonly queriesWithTypes: QueryWithTypes[] = [];
  /** `Запрос.Текст = ТекстХ` → имя метки, если текст пришёл с типом. */
  private readonly textLabels = new Map<string, string>();
  private fileName = "<module>";
  /** Режим совместимости с обычным 1С (`CheckOptions.compat`). */
  private compat = false;
  /**
   * Имена, объявленные где-либо в теле текущей рутины (включая итераторы
   * `Для`/`Для Каждого` и присвоения внутри циклов/ветвлений): в 1С область
   * видимости — процедура, а не блок, поэтому `Х` после цикла — не опечатка.
   */
  private routineNames = new Set<string>();
  /** Выражение, тип которого уже записан в `onType` более узким диапазоном. */
  private suppressTop: A.Expr | null = null;

  constructor(
    private readonly diagnostics: DiagnosticBag,
    private readonly options: CheckOptions,
  ) {}

  checkModule(file: A.SourceFile): void {
    this.compat = this.options.compat ?? false;
    this.scopes.length = 0;
    this.routines.clear();
    this.typeAliases.clear();
    this.platformTypeMap.clear();
    this.queryTextTypes.clear();
    this.queryTextVars.clear();
    this.queryResultVars.clear();
    this.textLabels.clear();
    this.queriesWithTypes.length = 0;
    this.fileName = this.options.moduleName ?? file.file;
    this.pushScope();
    // Привязки платформенных типов (`#1c СправочникСсылка.X = Имя;`).
    for (const item of file.items) {
      if (item.kind === "PlatformTypeMap") {
        this.platformTypeMap.set(item.platformName.toLowerCase(), item.aliasName);
      }
    }
    // Type aliases first. Повторное объявление того же имени — ошибка:
    // иначе второе молча затирает первое.
    for (const item of file.items) {
      if (item.kind !== "TypeAliasDecl") continue;
      const key = item.name.toLowerCase();
      const prev = this.typeAliases.get(key);
      if (prev) {
        this.diagnostics.error(
          item.span,
          `Повторное объявление типа "${item.name}" (уже объявлен на строке ${prev.decl.span.start.line})`,
          "E3083",
        );
        continue;
      }
      this.typeAliases.set(key, { decl: item, params: item.typeParams });
    }
    // Тип результата запроса: `#1c ТекстОстатков = …ТекстЗапроса<…>`.
    // Ключом служит имя привязки (метка текста), а не сам текст: одно и то же
    // имя переменной может нести разные запросы в разных процедурах.
    for (const item of file.items) {
      if (item.kind !== "PlatformTypeMap") continue;
      const type = this.typeAliases.get(item.aliasName.toLowerCase())?.decl.type;
      if (!type) continue;
      const kind = queryColumnsOfTypeExpr(type, this.typeAliases);
      if (kind) this.queryTextTypes.set(item.platformName.toLowerCase(), kind);
    }
    // Hoist routine signatures.
    const seenRoutines = new Map<string, A.FunctionDecl | A.ProcedureDecl>();
    for (const item of file.items) {
      if (item.kind === "FunctionDecl" || item.kind === "ProcedureDecl") {
        const key = item.name.toLowerCase();
        const prev = seenRoutines.get(key);
        if (prev) {
          this.diagnostics.error(
            item.span,
            `Повторное объявление "${item.name}" (уже объявлено как ${prev.kind === "FunctionDecl" ? "функция" : "процедура"} на строке ${prev.span.start.line})`,
            "E3080",
          );
        } else {
          seenRoutines.set(key, item);
        }
      }
      if (item.kind === "FunctionDecl") {
        this.routines.set(item.name.toLowerCase(), {
          name: item.name,
          params: this.resolveParamTypes(item.params, item.typeParams),
          ...(() => {
            const { min, max } = paramBounds(item.params);
            return { minParams: min, maxParams: max };
          })(),
          // Annotated return is resolved now; a bare function's return type is
          // inferred lazily from its body on first use (`ensureReturn`).
          returnType: item.returnType ? this.resolveRoutineReturn(item) : undefined,
          isFunction: true,
          typeParams: item.typeParams,
          span: item.span,
          decl: item,
        });
      } else if (item.kind === "ProcedureDecl") {
        this.routines.set(item.name.toLowerCase(), {
          name: item.name,
          params: this.resolveParamTypes(item.params, item.typeParams),
          ...(() => {
            const { min, max } = paramBounds(item.params);
            return { minParams: min, maxParams: max };
          })(),
          returnType: undefined,
          isFunction: false,
          typeParams: item.typeParams,
          span: item.span,
          decl: item,
        });
      }
    }
    for (const item of file.items) {
      switch (item.kind) {
        case "TypeAliasDecl":
        case "PlatformTypeMap":
        case "Directive":
          break;
        case "FunctionDecl":
          // Объявление из деклараций (без тела) — только сигнатура.
          if (!item.declStub) this.checkRoutine(item);
          break;
        case "ProcedureDecl":
          this.checkRoutine(item);
          break;
        default:
          this.checkStatement(item);
      }
    }
    this.popScope();
  }

  // ===== scopes =====

  private pushScope(): void {
    this.scopes.push(new Map());
  }

  private popScope(): void {
    this.scopes.pop();
  }

  private lookup(name: string): Binding | undefined {
    const key = name.toLowerCase();
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const b = this.scopes[i]!.get(key);
      if (b) return b;
    }
    return undefined;
  }

  private declare(name: string, type: T.Type, initialized: boolean, span: Span): void {
    const scope = this.scopes[this.scopes.length - 1]!;
    const key = name.toLowerCase();
    if (scope.has(key)) {
      this.diagnostics.warning(span, `Переменная "${name}" уже объявлена в этой области`, "W3001");
    }
    scope.set(key, { name, type, initialized });
  }

  // ===== types =====

  /** Стек разрешаемых имён типов — защита от циклов (A = B, B = A). */
  private readonly resolvingTypes = new Set<string>();

  /**
   * Разрешение псевдонима с кэшем. Рекурсивные структуры (`А = {П: А}`)
   * получают «заглушку», которая достраивается по завершении — тип один и тот же
   * объект, поэтому цикл не разворачивается бесконечно.
   */
  private resolveAliasCached(name: string, body: A.TypeExpr): T.Type {
    const key = name.toLowerCase();
    const cached = this.resolvedAliasCache.get(key);
    if (cached) return cached;

    const placeholder = this.aliasPlaceholders.get(key);
    // Только сам псевдоним — заглушка (его поля ещё вычисляются); остальные
    // ранние ссылки (`XСсылкаДанные` на `XСсылка`) — «неизвестно», не заглушка.
    if (placeholder && placeholder.alias === key) return placeholder;

    const hole: T.StructType = { kind: "Struct", fields: new Map(), alias: key };
    this.aliasPlaceholders.set(key, hole);
    try {
      const resolved = this.resolveType(body);
      if (resolved.kind === "Struct" && resolved !== hole) {
        // Заполняем заглушку ссылками на поля — все циклы увидят полный тип.
        for (const [k, f] of resolved.fields) hole.fields.set(k, f);
        this.resolvedAliasCache.set(key, hole);
        return hole;
      }
      this.resolvedAliasCache.set(key, resolved);
      return resolved;
    } finally {
      this.aliasPlaceholders.delete(key);
    }
  }

  private resolveTypeNameGuarded(
    name: string,
    te: A.TypeExpr,
    resolve: () => T.Type,
  ): T.Type {
    const key = name.toLowerCase();
    if (this.resolvingTypes.has(key)) {
      // Циклический псевдоним/привязка: разрываем, считаем динамикой.
      return T.ANY;
    }
    this.resolvingTypes.add(key);
    try {
      return resolve();
    } finally {
      this.resolvingTypes.delete(key);
    }
  }

  /**
   * Кэш разрешённых псевдонимов/привязок: без него рекурсивные ссылки между
   * структурами (Номенклатура → Упаковки → …) раскрываются экспоненциально.
   */
  private readonly resolvedAliasCache = new Map<string, T.Type>();
  /** Тип в процессе вычисления (для рекурсивных структур — «ленивая» ссылка). */
  private readonly aliasPlaceholders = new Map<string, T.StructType>();

  private resolveType(te: A.TypeExpr): T.Type {
    switch (te.kind) {
      case "UnionType": {
        return T.union(te.members.map((m) => this.resolveType(m)));
      }
      case "NamedType": {
        const name = te.parts[0]!.toLowerCase();
        if (te.parts.length === 1 && name === "любой") {
          if (this.options.strict) {
            this.diagnostics.warning(te.span, "Явный тип \"Любой\" в строгом режиме — используйте осознанно", "W3050");
          }
        }
        // A type variable from the enclosing routine/alias declaration.
        if (te.parts.length === 1) {
          const tp = this.typeParams.get(name);
          if (tp) return tp;
        }
        const alias = this.resolveAlias(te.parts);
        if (alias) {
          // Псевдоним, который уже вычисляется (взаимные ссылки, привязка
          // `XДанные` → `X` изнутри `X`): его полей ещё нет — «неизвестно».
          if (this.aliasPlaceholders.has(alias.decl.name.toLowerCase()) || this.resolvingTypes.has(alias.decl.name.toLowerCase())) {
            return this.metaBindingOfParts(te.parts) ?? T.ANY;
          }
          return this.resolveAliasCached(alias.decl.name, alias.decl.type);
        }
        // Тип конфигурации (`СправочникСсылка.X`, перечисление) по привязке
        // `#1c` из деклараций — статичный: опечатка в реквизите — ошибка.
        const bound = this.metaBindingOfParts(te.parts);
        if (bound) return bound;
        // Платформенное имя, для которого есть декларация из конфигурации.
        // Привязка может ссылаться на псевдоним, который встретится позже
        // (`XСсылкаДанные` в реквизитах, объявленный ниже) — тогда это тип
        // самого платформенного имени: его разберёт `metaBindingOfParts`.
        const mapped = this.platformTypeMap.get(te.parts.join(".").toLowerCase());
        if (mapped) {
          const target = this.typeAliases.get(mapped.toLowerCase());
          if (target) {
            // Псевдоним ещё вычисляется (встретился раньше) — его полей нет.
            if (this.aliasPlaceholders.has(mapped.toLowerCase()) || this.resolvingTypes.has(mapped.toLowerCase())) {
              return this.metaBindingOfParts(te.parts) ?? T.ANY;
            }
            return this.resolveAliasCached(mapped, target.decl.type);
          }
          return this.metaBindingOfParts(te.parts) ?? T.ANY;
        }
        const resolved = resolveTypeName(te.parts);
        // Ссылочные «…Данные»-типы (`XСсылкаДанные`, `XЗначениеДанные`) — это
        // формула деклараций: если псевдоним не разрешился сейчас (цикл/вперёд-
        // ссылка), тип «неизвестен», а не ошибка.
        if (resolved.kind === "Unknown" && te.parts.length === 1 && /(Ссылка|Значение)Данные$/u.test(te.parts[0]!)) {
          return T.ANY;
        }
        // Ссылочное платформенное имя без объекта (`ДокументСсылка`,
        // `СправочникСсылка`, `ПланОбменаСсылка`, …) — валидный тип 1С
        // (любой объект такого вида): динамика, не опечатка.
        if (resolved.kind === "Unknown" && te.parts.length === 1 && REF_TYPE_PREFIXES.has(name)) {
          return T.ANY;
        }
        // Встроенное перечисление платформы (`ВидГраницы`).
        if (resolved.kind === "Unknown" && te.parts.length === 1) {
          const builtinEnumValue = builtinEnumValueType(name);
          if (builtinEnumValue) return builtinEnumValue;
        }
        // Квалифицированное ссылочное имя без деклараций
        // (`СправочникСсылка.X`, `ДокументСсылка.X`, `ПеречислениеСсылка.X`)
        // — валидный тип 1С: Struct{meta} с пустыми полями, чтобы hover/тип
        // показывали имя, а не `Любой` (реквизиты подтянутся с декларациями).
        if (te.parts.length >= 2) {
          const refFallback = this.refMetaFallback(te.parts.join(".").toLowerCase(), te.parts.slice(1).join("."));
          if (refFallback.kind !== "Any") return refFallback;
        }
        // Квалифицированное платформенное имя — допустимая динамика.
        if (resolved.kind === "Unknown" && te.parts.length === 1) {
          const key = `${te.span.file}:${te.span.start.offset}`;
          if (!this.reportedUnknownTypes.has(key)) {
            this.reportedUnknownTypes.add(key);
            this.diagnostics.error(
              te.span,
              `Неизвестный тип "${te.parts.join(".")}"`,
              "E3081",
            );
          }
          return T.ANY;
        }
        return resolved;
      }
      case "GenericType": {
        const base = resolveTypeName(te.name.parts);
        // Generic user type alias: `Тип Пары<A, B> = ...` used as `Пары<Число, Строка>`.
        if (te.name.parts.length === 1) {
          const alias = this.typeAliases.get(te.name.parts[0]!.toLowerCase());
          if (alias && alias.params.length > 0) {
            const args = te.args.map((a) => this.resolveType(a));
            const saved = this.typeParams;
            const env = new Map(saved);
            alias.params.forEach((p, i) => {
              const argsType = args[i];
              env.set(p.toLowerCase(), (argsType ?? T.ANY) as T.TypeParamType);
            });
            this.typeParams = env;
            try {
              return this.resolveType(alias.decl.type);
            } finally {
              this.typeParams = saved;
            }
          }
        }
        const args = te.args.map((a) => this.resolveType(a));
        if (base.kind === "Collection") {
          return { kind: "Generic", name: base.name, args };
        }
        return T.ANY;
      }
      case "FuncType": {
        return {
          kind: "Function",
          params: te.params.map((p) => this.resolveType(p)),
          returnType: this.resolveType(te.returnType),
        };
      }
      case "StructType": {
        const fields = new Map<string, T.StructField>();
        for (const f of te.fields) {
          const key = f.name.toLowerCase();
          fields.set(key, {
            name: f.name,
            key,
            type: this.resolveType(f.type),
            optional: f.optional,
          });
        }
        return { kind: "Struct", fields };
      }
    }
  }

  private resolveAlias(parts: string[]): { decl: A.TypeAliasDecl; params: string[] } | undefined {
    if (parts.length !== 1) return undefined;
    return this.typeAliases.get(parts[0]!.toLowerCase());
  }

  /**
   * Instantiate a routine's parameter types. `typeParams` declares the
   * routine's type variables; occurrences of those names resolve to the
   * (uninstantiated) `TypeParam` type.
   */
  private resolveParamTypes(params: A.Param[], typeParams: string[]): T.Type[] {
    const saved = this.typeParams;
    this.typeParams = new Map();
    for (const tp of typeParams) this.typeParams.set(tp.toLowerCase(), { kind: "TypeParam", name: tp });
    try {
      return params.map((p) => (p.type ? this.resolveType(p.type) : T.ANY));
    } finally {
      this.typeParams = saved;
    }
  }

  private resolveRoutineReturn(decl: A.FunctionDecl): T.Type {
    const saved = this.typeParams;
    this.typeParams = new Map();
    for (const tp of decl.typeParams) this.typeParams.set(tp.toLowerCase(), { kind: "TypeParam", name: tp });
    try {
      if (decl.returnType) return this.resolveType(decl.returnType);
      return this.inferReturnType(decl.body);
    } finally {
      this.typeParams = saved;
    }
  }

  /**
   * Lazily infer a bare function's return type from its body. Guards against
   * cycles (`a` returns `b(...)`, `b` returns `a(...)`): a routine marked as
   * being inferred yields `undefined`, treated as `Любой` by the caller.
   */
  private ensureReturn(routine: RoutineInfo): T.Type | undefined {
    if (routine.returnType) return routine.returnType;
    if (!routine.isFunction || !routine.decl) return routine.returnType;
    // Взаимная рекурсия без аннотаций: пока тип одной функции вычисляется,
    // другая получает гипотезу — функцию, завершающуюся без `Возврат`, то есть
    // `Неопределено`. Это исключает зацикливание и не глушит проверки.
    if (routine.inferring) return T.UNDEFINED;

    // Пробный прогон тела над ЧИСТОЙ копией контекста: имена, псевдонимы и
    // поток восстанавливаются после него. Область видимости не снимаем —
    // withRouteScope сам закроет созданную им.
    const aliasesSnapshot = new Map(this.typeAliases);
    const flowSnapshot = this.flow;
    const typeParamsSnapshot = this.typeParams;
    const scopesBeforeRun = this.scopes.length;

    routine.inferring = true;
    let inferred: T.Type;
    this.typeParams = this.makeTypeParamEnv(routine.typeParams);
    try {
      inferred = this.withRouteScope(routine, () => this.inferReturnType(routine.decl!.body));
    } finally {
      this.typeParams = typeParamsSnapshot;
      routine.inferring = false;
      // Снимаем только области, накопленные внутри прогона.
      this.scopes.length = scopesBeforeRun;
      this.typeAliases.clear();
      for (const [k, v] of aliasesSnapshot) this.typeAliases.set(k, v);
      this.flow = flowSnapshot;
    }

    routine.returnType = inferred;
    return inferred;
  }

  /**
   * Run `fn` with a scope containing the routine's parameters (as visible
   * names), so context-free inference can resolve `return Параметр.Свойство`.
   */
  private withRouteScope<T>(routine: RoutineInfo, fn: () => T): T {
    this.pushScope();
    // Имена, присвоенные в теле (неявная локальная декларация), видны при
    // контекстно-независимом инференсе: `Возврат Р` должен найти `Р`.
    if (routine.decl) this.declareAssignedNames(routine.decl.body);
    for (const p of routine.decl?.params ?? []) {
      const saved = routine.params[routine.decl?.params.indexOf(p) ?? -1] ?? T.ANY;
      this.declare(p.name, saved, true, p.span);
    }
    try {
      return fn();
    } finally {
      this.popScope();
    }
  }

  /**
   * Declare (in the current scope) every name assigned anywhere in the body,
   * for context-free return inference. Types start as `Любой`; the inference
   * walk refines them via `checkExpr` only if it needs to, which is not the
   * case for typed locals resolved from their annotations.
   */
  private declareAssignedNames(body: A.Statement[]): void {
    const visit = (stmts: A.Statement[]): void => {
      for (const s of stmts) {
        if (s.kind === "VarDeclStatement") {
          this.declare(s.name, s.type ? this.resolveType(s.type) : T.ANY, true, s.span);
        } else if (s.kind === "LegacyVarDecl") {
          for (const n of s.names) if (!this.lookup(n)) this.declare(n, T.ANY, true, s.span);
        } else if (s.kind === "AssignStatement" && s.target.kind === "NameExpression") {
          if (!this.lookup(s.target.name)) {
            // Тип из второго прохода неизвестен; пробный прогон тела использует
            // контекстно-независимый `inferExprType`, который обновит его.
            this.declare(s.target.name, this.inferExprType(s.value), true, s.span);
          }
        } else if (s.kind === "IfStatement") {
          for (const b of s.branches) visit(b.body);
          if (s.elseBody) visit(s.elseBody);
        } else if (s.kind === "TryStatement") {
          visit(s.tryBody);
          visit(s.catchBody);
        } else if (
          s.kind === "WhileStatement" ||
          s.kind === "ForStatement" ||
          s.kind === "ForEachStatement"
        ) {
          visit(s.body);
        }
      }
    };
    visit(body);
    // `Результат = Новый Структура(); Результат.Вставить("Поле", Значение)…`
    // — в пробном прогоне (контекстный вывод возврата) `Вставить` не
    // выполняется, поэтому поле в тип структуры не попадает. Применяем все
    // `Имя.Вставить("Строка", значение)` в теле к объявленному типу `Имя`.
    const applyInserts = (stmts: A.Statement[]): void => {
      for (const s of stmts) {
        if (
          s.kind === "CallStatement" &&
          s.call.kind === "CallExpression" &&
          s.call.callee.kind === "PropertyAccessExpression" &&
          s.call.callee.object.kind === "NameExpression" &&
          s.call.callee.property.toLowerCase() === "вставить"
        ) {
          const b = this.lookup(s.call.callee.object.name);
          if (b && b.type.kind === "Struct" && b.type.meta === undefined) {
            const args = s.call.args;
            const nameArg = args[0];
            if (nameArg && nameArg.kind === "StringLiteral") {
              const names = nameArg.value.split(",").map((x) => x.trim()).filter((x) => x.length > 0);
              for (let i = 0; i < names.length; i++) {
                const fk = names[i]!.toLowerCase();
                if (b.type.fields.has(fk)) continue;
                const valueArg = args[i + 1];
                const vt = valueArg ? this.inferExprType(valueArg) : T.ANY;
                b.type.fields.set(fk, { name: names[i]!, key: fk, type: vt, optional: false });
              }
            }
          }
        }
        if (s.kind === "IfStatement") {
          for (const br of s.branches) applyInserts(br.body);
          if (s.elseBody) applyInserts(s.elseBody);
        } else if (s.kind === "TryStatement") {
          applyInserts(s.tryBody);
          applyInserts(s.catchBody);
        } else if (s.kind === "WhileStatement" || s.kind === "ForStatement" || s.kind === "ForEachStatement") {
          applyInserts(s.body);
        }
      }
    };
    applyInserts(body);
  }

  /**
   * Infer the return type of a function body with no annotation: collect the
   * types of every `Возврат <expr>` expression and join them. `inferExprType`
   * is a context-free evaluation of an expression's type (no flow narrowing,
   * but full expression support: calls, properties, operators, ternaries).
   */
  private inferReturnType(body: A.Statement[]): T.Type {
    const types: T.Type[] = [];
    let sawBareReturn = false;
    const scan = (stmts: A.Statement[]): void => {
      for (const s of stmts) {
        if (s.kind === "ReturnStatement") {
          if (s.value) types.push(this.inferExprType(s.value));
          else sawBareReturn = true;
        } else if (s.kind === "IfStatement") {
          for (const b of s.branches) scan(b.body);
          if (s.elseBody) scan(s.elseBody);
        } else if (s.kind === "TryStatement") {
          scan(s.tryBody);
          scan(s.catchBody);
        } else if (s.kind === "WhileStatement") scan(s.body);
        else if (s.kind === "ForStatement" || s.kind === "ForEachStatement") scan(s.body);
      }
    };
    scan(body);
    if (sawBareReturn) types.push(T.UNDEFINED);
    // No `Возврат` at all: the function falls off its end and yields
    // `Неопределено` — it does NOT mean "unknown". Reporting `Любой` here
    // would silently silence arithmetic and assignment checks on the result.
    if (types.length === 0) return T.UNDEFINED;
    // Control may reach the end without executing any `Возврат` (e.g. a
    // non-exhaustive `Если`, or the function has no return statements), so
    // `Неопределено` is part of the result either way.
    if (!bodyAlwaysReturns(body)) types.push(T.UNDEFINED);
    return T.union(types);
  }

  /**
   * Context-free type of an expression. Unlike `checkExpr`, this never
   * reports and never consults the flow state; it resolves names against the
   * routine scopes and platform declarations and recurses structurally.
   */
  private inferExprType(e: A.Expr): T.Type {
    switch (e.kind) {
      case "NumberLiteral":
        return T.NUMBER;
      case "StringLiteral":
        return T.STRING;
      case "DateLiteral":
        return T.DATE;
      case "BooleanLiteral":
        return T.BOOLEAN;
      case "UndefinedLiteral":
        return T.UNDEFINED;
      case "NullLiteral":
        return T.NULL;
      case "NameExpression": {
        // Имя типа (`Новый Менеджер`): псевдоним-структура без параметров и
        // привязка `#1c` — это тип, а не переменная/глобальная функция.
        if (this.lookup(e.name) === undefined && !this.routines.has(e.name.toLowerCase())) {
          const typeRef = this.typeNameFallback(e.name);
          if (typeRef) return typeRef;
        }
        if (this.isTopLevelName(e)) {
          const manager = this.managerTypeOfCollection(e.name);
          if (manager) return manager;
        }
        const b = this.lookup(e.name);
        if (b) return b.type;
        const g = GLOBALS.get(e.name.toLowerCase());
        if (g) return { kind: "Function", params: g.variadic ? null : g.params ?? [], returnType: g.returnType };
        const routine = this.routines.get(e.name.toLowerCase());
        if (routine) {
          const ret = this.ensureReturn(routine);
          if (ret) return { kind: "Function", params: routine.params, returnType: ret, typeParams: routine.typeParams };
        }
        return T.ANY;
      }
      case "CallExpression": {
        const calleeT = this.inferExprType(e.callee);
        // `Справочники.X.Метод(...)` — вызов члена менеджера из деклараций.
        if (e.callee.kind === "PropertyAccessExpression") {
          const manager = this.managerTypeFromCollection(e.callee.object) ?? this.managerOfCollectionObject(e.callee.object);
          if (manager && manager.kind === "Struct" && manager.fields.size > 0) {
            const member = this.structField(manager, e.callee.property);
            if (!member) {
              const bound = this.managerMemberBinding(e.callee.object, e.callee.property);
              if (bound) return bound;
            }
            if (member && member.kind === "Function") {
              if (member.typeParams && member.typeParams.length > 0) {
                const env = new Map<string, T.Type>();
                const params = member.params ?? [];
                for (let i = 0; i < Math.min(params.length, e.args.length); i++) {
                  this.unifyTypeVars(params[i]!, this.inferExprType(e.args[i]!), env);
                }
                return this.substituteTypeVars(member.returnType, env);
              }
              return member.returnType;
            }
            return T.ANY;
          }
        }
        if (calleeT.kind === "Function") {
          // Generic call: unify type variables against the inferred args.
          if (calleeT.typeParams && calleeT.typeParams.length > 0) {
            const env = new Map<string, T.Type>();
            const params = calleeT.params ?? [];
            for (let i = 0; i < Math.min(params.length, e.args.length); i++) {
              this.unifyTypeVars(params[i]!, this.inferExprType(e.args[i]!), env);
            }
            return this.substituteTypeVars(calleeT.returnType, env);
          }
          return calleeT.returnType;
        }
        if (e.callee.kind === "PropertyAccessExpression") {
          // Колонки известны и для `Запрос.Выполнить().Выбрать()` — цепочки:
          // `resultColumnsOfCall` проходит вложенные вызовы.
          const chainCols = this.resultColumnsOfCall(e);
          const qr =
            this.queryCallType(e.callee) ??
            this.queryResultOf(e.callee.property.toLowerCase(), chainCols) ??
            this.evolveQueryCall(e.callee, this.inferExprType(e.callee.object));
          if (qr) return qr;
          const recvT = this.inferExprType(e.callee.object);
          const meth = methodsFor(recvT).get(e.callee.property.toLowerCase());
          if (meth) {
            const gotObject = this.getObjectReturnOf(e.callee.property, recvT);
            if (gotObject) return gotObject;
            if (meth.specialize) {
              const argTypes = e.args.map((a) => this.inferExprType(a));
              return meth.specialize(argTypes) ?? meth.returnType;
            }
            return meth.returnType;
          }
        }
        return T.ANY;
      }
      case "PropertyAccessExpression": {
        // Менеджер коллекции (`Справочники.X`) и его члены — из деклараций.
        // Приоритет — привязка `#1c Справочники.X`: у неё полный состав
        // (реквизиты + стандартные методы, возвращающие ссылку).
        const manager = this.managerOfCollectionObject(e.object) ?? this.managerTypeFromCollection(e.object);
        if (manager && manager.kind === "Struct" && e.object.kind === "PropertyAccessExpression") {
          if (manager.fields.size > 0) {
            const field = this.structField(manager, e.property);
            if (field) return field;
          }
        }
        const bound = this.metaBindingType(e);
        if (bound) return bound;
        const textHint = this.queryTextForMember(e);
        if (textHint) return textHint;
        // Колонки результата по имени переменной (`Выборка.Поле`) — до проверки
        // «открытости»: у известной выборки неизвестное поле — ошибка.
        // Если объект — callee вызова, диагностикой займётся CallExpression.
        if (e.object.kind === "NameExpression") {
          const cols = this.queryResultVars.get(e.object.name.toLowerCase());
          if (cols) {
            const field = queryColumnType(cols, e.property);
            if (field !== null) return field;
            this.diagnostics.error(e.span, `Результат запроса не содержит колонки "${e.property}"`, "E3032");
            return T.ANY;
          }
        }
        // `Перечисления.X` — привязанный из метаданных тип (структура значений).
        const enumMapped = this.platformTypeForPath(e);
        if (enumMapped) return enumMapped;
        const objT = this.inferExprType(e.object);
        if (objT.kind === "Struct") {
          const f = objT.fields.get(e.property.toLowerCase());
          if (f) return f.optional ? T.union([f.type, T.UNDEFINED]) : f.type;
        }
        if (objT.kind === "Collection" || objT.kind === "Generic") {
          const meth = methodsFor(objT).get(e.property.toLowerCase());
          if (meth && isPropertySig(meth)) return meth.returnType;
        }
        return T.ANY;
      }
      case "IndexAccessExpression": {
        const objT = this.inferExprType(e.object);
        if (collectionName(objT) === "массив") return this.elementOfType(objT);
        if (collectionName(objT) === "соответствие" && objT.kind === "Generic") {
          return T.union([objT.args[1] ?? T.ANY, T.UNDEFINED]);
        }
        return T.ANY;
      }
      case "NewExpression": {
        const typeName = e.typeName.join(".").toLowerCase();
        // Generic-аргументы: `Новый Массив<Число>()` → `Массив<Число>`.
        if (e.typeArgs && e.typeArgs.length > 0) {
          if (typeName === "массив") {
            return { kind: "Generic", name: "Массив", args: [this.resolveType(e.typeArgs[0]!)] };
          }
          if (typeName === "соответствие") {
            const args = e.typeArgs.map((a) => this.resolveType(a));
            return { kind: "Generic", name: "Соответствие", args };
          }
        }
        // `Новый Структура` без литерала — «открытая» структура (состав
        // задаётся `.Вставить(...)`), а не безымянная коллекция.
        if (typeName === "структура") {
          const fromLiteral = this.structFromArgs(e);
          return fromLiteral ?? { kind: "Struct", fields: new Map() };
        }
        if (typeName === "массив") return { kind: "Collection", name: "Массив" };
        if (typeName === "соответствие") return { kind: "Collection", name: "Соответствие" };
        if (typeName === "таблицазначений") return { kind: "Collection", name: "ТаблицаЗначений" };
        // `Новый СправочникСсылка.X` / `Новый ДокументОбъект.X` — тип из
        // деклараций (реквизиты проверяются), иначе платформенный объект.
        return this.metaBindingOfParts(e.typeName) ?? newObjectType(e.typeName) ?? T.ANY;
      }
      case "UnaryExpression": {
        if (e.operator === "Не") return T.BOOLEAN;
        return T.NUMBER;
      }
      case "BinaryExpression": {
        switch (e.operator) {
          case "И":
          case "Или":
          case "=":
          case "<>":
          case "<":
          case "<=":
          case ">":
          case ">=":
            return T.BOOLEAN;
          case "+": {
            const lt = this.inferExprType(e.left);
            if (lt.kind === "Primitive" && lt.name === "Строка") return T.STRING;
            // `Дата + Число` → Дата (прибавление секунд).
            if (lt.kind === "Primitive" && lt.name === "Дата") return T.DATE;
            return T.NUMBER;
          }
          default:
            // `Дата - Число` → Дата, `Дата - Дата` → Число.
            if (e.operator === "-") {
              const lt = this.inferExprType(e.left);
              const rt = this.inferExprType(e.right);
              if (lt.kind === "Primitive" && lt.name === "Дата" && !(rt.kind === "Primitive" && rt.name === "Дата")) {
                return T.DATE;
              }
            }
            return T.NUMBER;
        }
      }
      case "TernaryExpression":
        return T.union([this.inferExprType(e.thenExpr), this.inferExprType(e.elseExpr)]);
      case "NullishExpression": {
        // Результат — `left` без `Неопределено`, объединённый с `right`.
        const lt = removeUndefined(this.inferExprType(e.left));
        const rt = this.inferExprType(e.right);
        return T.union([lt, rt]);
      }
      case "ArrowFunctionExpression": {
        return {
          kind: "Function",
          params: e.params.map((p) => (p.type ? this.resolveType(p.type) : T.ANY)),
          returnType: e.returnType ? this.resolveType(e.returnType) : this.inferExprType(e.body),
        };
      }
      case "StructLiteralExpr": {
        const fields = new Map<string, T.StructField>();
        for (const f of e.fields) {
          const key = f.name.toLowerCase();
          fields.set(key, { name: f.name, key, type: this.inferExprType(f.value), optional: false });
        }
        return { kind: "Struct", fields };
      }
      case "ArrayLiteralExpr": {
        return arrayLiteralType(e.elements.map((el) => this.inferExprType(el)));
      }
    }
  }

  private elementOfType(t: T.Type): T.Type {
    if (t.kind === "Generic") return t.args[0] ?? T.ANY;
    if (t.kind === "Collection") {
      if (t.columns) return { kind: "Collection", name: "СтрокаТаблицыЗначений", columns: t.columns };
      return t.element ?? T.ANY;
    }
    return T.ANY;
  }

  private literalType(e: A.Expr): T.Type {
    switch (e.kind) {
      case "NumberLiteral":
        return T.NUMBER;
      case "StringLiteral":
        return T.STRING;
      case "DateLiteral":
        return T.DATE;
      case "BooleanLiteral":
        return T.BOOLEAN;
      case "UndefinedLiteral":
        return T.UNDEFINED;
      case "NullLiteral":
        return T.NULL;
      default:
        return T.ANY;
    }
  }

  // ===== routines =====

  /**
   * Захват внешних переменных вложенной функцией/лямбдой: снимаем
   * захваченные имена (кто не параметр, не объявлен внутри и не глобальная
   * функция/платформа) и записываем их в `captures` + имя скрытого
   * параметра-контекста. Эмиттер передаёт контекст-объект `Новый Структура`
   * при вызове и читает поля `Контекст.<Имя>` внутри вынесенной функции.
   */
  private collectCaptures(
    params: A.Param[],
    body: A.Statement[],
    typeParams: string[],
    target: { captures?: { name: string; key: string }[]; contextParam?: string },
  ): void {
    const allowed = new Set<string>();
    for (const p of params) allowed.add(p.name.toLowerCase());
    for (const name of declaredLocalsOf(body)) allowed.add(name);
    for (const t of typeParams) allowed.add(t.toLowerCase());

    // Имена, переприсвоенные после определения функции/лямбды, в контексте
    // были бы «снимком» старого значения — отказываемся от захвата по имени
    // (переменная должна передаваться параметром или читаться глобально).
    const found = new Map<string, string>();
    const visit = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      const n = node as Record<string, unknown>;
      if (n["kind"] === "NameExpression") {
        const name = String(n["name"] ?? "");
        const key = name.toLowerCase();
        // Внешняя переменная: есть в областях видимости и не является
        // глобальной/функцией модуля/вложенной функцией рутины.
        if (
          key.length > 0 &&
          !allowed.has(key) &&
          !GLOBALS.has(key) &&
          this.lookup(key) !== undefined &&
          !found.has(key)
        ) {
          found.set(key, name);
        }
      }
      for (const value of Object.values(n)) {
        if (Array.isArray(value)) for (const v of value) visit(v);
        else if (value && typeof value === "object") visit(value);
      }
    };
    visit(body);
    if (found.size === 0) return;
    // Имя в контекст-объекте — как в исходнике (`ЕстьВБазе`), а не нижний регистр.
    target.captures = [...found.entries()].map(([key, name]) => ({ name, key: name }));
    target.contextParam = this.nextContextParam(body);
  }

  /**
   * Уникальное имя скрытого параметра-контекста в теле: если у функции уже
   * есть параметр/локальная `__Контекст` — берём `__Контекст_2` и т.д.
   */
  private nextContextParam(body: A.Statement[]): string {
    const used = new Set<string>();
    for (const s of this.scopes) for (const k of s.keys()) used.add(k);
    for (const n of declaredNamesOf(body)) used.add(n);
    let name = "__Контекст";
    let n = 2;
    while (used.has(name.toLowerCase())) {
      name = `__Контекст_${n}`;
      n++;
    }
    return name;
  }

  /**
   * Захват внешних имён вложенной функцией (NestedRoutine): пишем и в
   * узел `NestedRoutine` (его читает эмиттер), и в саму функцию.
   */
  private checkCaptures(
    decl: A.FunctionDecl | A.ProcedureDecl,
    node?: A.NestedRoutine,
  ): void {
    this.collectCaptures(decl.params, decl.body, decl.typeParams, decl);
    if (node && decl.captures && decl.contextParam) {
      node.captures = decl.captures;
      node.contextParam = decl.contextParam;
    }
  }

  /** Запросы модуля с известными колонками (после `checkModule`). */
  queryTypes(): QueryWithTypes[] {
    return [...this.queriesWithTypes];
  }

  /** Проверить модуль и вернуть запросы с выведенными колонками. */
  runQueries(file: A.SourceFile): QueryWithTypes[] {
    this.checkModule(file);
    return this.queryTypes();
  }

  /**
   * Только собрать запросы с колонками — без проверки типов. Для действий
   * редактора: одно чтение литерала `Запрос.Текст = "ВЫБРАТЬ …"` по обходу AST.
   */
  scanQueries(file: A.SourceFile): QueryWithTypes[] {
    const qc = this.options.queryColumns;
    if (!qc) return [];
    const out: QueryWithTypes[] = [];
    const visit = (stmts: A.Statement[]): void => {
      for (const s of stmts) {
        if (s.kind === "AssignStatement") {
          // `Запрос.Текст = "ВЫБРАТЬ …"` и `Запрос = Новый Запрос("ВЫБРАТЬ …")`.
          const v = s.value;
          let text: string | null = null;
          let queryVar: string | null = null;
          if (s.target.kind === "PropertyAccessExpression" && s.target.property.toLowerCase() === "текст") {
            if (s.target.object.kind === "NameExpression" && v.kind === "StringLiteral") {
              text = v.value;
              queryVar = s.target.object.name.toLowerCase();
            }
          } else if (s.target.kind === "NameExpression" && v.kind === "NewExpression") {
            const arg = v.args[0];
            if (v.typeName.join(".").toLowerCase() === "запрос" && arg && arg.kind === "StringLiteral") {
              text = arg.value;
              queryVar = s.target.name.toLowerCase();
            }
          }
          if (text !== null && queryVar !== null && QUERY_LITERAL_RE.test(text)) {
            let columns: ResultColumn[] = [];
            try {
              columns = qc(text).columns ?? [];
            } catch {
              columns = [];
            }
            if (columns.length > 0) {
              out.push({ text, queryVar, columns, span: v.span });
            }
          }
        }
        if (s.kind === "IfStatement") {
          for (const b of s.branches) visit(b.body);
          if (s.elseBody) visit(s.elseBody);
        } else if (s.kind === "TryStatement") {
          visit(s.tryBody);
          visit(s.catchBody);
        } else if (s.kind === "WhileStatement" || s.kind === "ForStatement" || s.kind === "ForEachStatement") {
          visit(s.body);
        } else if (s.kind === "NestedRoutine") {
          visit(s.routine.body);
        }
      }
    };
    visit(file.items.filter((i): i is A.FunctionDecl | A.ProcedureDecl => i.kind === "FunctionDecl" || i.kind === "ProcedureDecl").flatMap((r) => r.body));
    return out;
  }

  private checkRoutine(decl: A.FunctionDecl | A.ProcedureDecl): void {
    // Подсказки типов текстов запросов из объявлений модуля (`#1c … =
    // <ТекстЗапроса<…>>`): локально в routine, чтобы схема не текла.
    // Состояние потока и контекста возврата — на всё время проверки этой
    // routine (важно для вложенных функций: наружу ничего не должно утечь).
    const savedFlow = this.flow;
    const savedReturnType = this.currentReturnType;
    const savedIsFunction = this.currentIsFunction;
    const savedRoutines = new Map(this.routines);
    this.pushScope();
    // Establish the routine's type-parameter environment.
    const savedTypeParams = this.typeParams;
    this.typeParams = this.makeTypeParamEnv(decl.typeParams);
    const declaredReturn: A.TypeExpr | null = decl.kind === "FunctionDecl" ? decl.returnType : null;
    this.currentReturnType =
      decl.kind === "FunctionDecl"
        ? declaredReturn
          ? this.resolveType(declaredReturn)
          : T.ANY
        : T.UNDEFINED;
    this.currentIsFunction = decl.kind === "FunctionDecl";
    // Псевдонимы текстов запросов — на время проверки routine (переменные
    // разных процедур не должны «видеть» чужие типы).
    this.queryTextVars.clear();
    this.queryResultVars.clear();
    this.textLabels.clear();
    this.scanQueryTextHint(decl);
    this.flow = makeState();
    this.loopStack.length = 0;
    this.loopDepth = 0;
    const savedRoutineNames = this.routineNames;
    this.routineNames = this.collectRoutineNames(decl.body);

    for (const p of decl.params) {
      const ptype = p.type ? this.resolveType(p.type) : this.implicitAny(p.span, p.name);
      if (p.defaultValue) {
        const dt = this.checkExpr(p.defaultValue);
        this.ensureAssignable(dt, ptype, p.defaultValue.span, `значение по умолчанию параметра "${p.name}"`);
      }
      this.declare(p.name, ptype, true, p.span);
      // Серийное наблюдение (декларации) перекрывается onType(span) в checkExpr.
      this.suppressTop = null;
      this.options.onType?.(p.nameSpan ?? p.span, ptype);
      this.flow.vars.set(p.name.toLowerCase(), { type: ptype, assigned: true });
    }

    this.checkBody(decl.body);

    if (decl.kind === "FunctionDecl") {
      this.checkReturnPolicy(decl);
    }
    this.popScope();
    this.routineNames = savedRoutineNames;
    this.typeParams = savedTypeParams;
    this.flow = savedFlow;
    this.currentReturnType = savedReturnType;
    this.currentIsFunction = savedIsFunction;
    this.routines.clear();
    for (const [k, v] of savedRoutines) this.routines.set(k, v);
  }

  /** Имена, которые объявляются в теле рутины где угодно (вкл. циклы/ветвления). */
  private collectRoutineNames(body: A.Statement[]): Set<string> {
    const names = new Set<string>();
    const visit = (stmts: A.Statement[]): void => {
      for (const s of stmts) {
        if (s.kind === "VarDeclStatement") names.add(s.name.toLowerCase());
        else if (s.kind === "LegacyVarDecl") for (const n of s.names) names.add(n.toLowerCase());
        else if (s.kind === "AssignStatement" && s.target.kind === "NameExpression") names.add(s.target.name.toLowerCase());
        else if (s.kind === "IfStatement") {
          for (const b of s.branches) visit(b.body);
          if (s.elseBody) visit(s.elseBody);
        } else if (s.kind === "TryStatement") {
          visit(s.tryBody);
          visit(s.catchBody);
        } else if (s.kind === "WhileStatement" || s.kind === "ForStatement" || s.kind === "ForEachStatement") {
          if (s.kind !== "WhileStatement") names.add(s.variable.toLowerCase());
          visit(s.body);
        } else if (s.kind === "NestedRoutine") {
          // Вложенная функция/процедура — отдельная область; её имена не считаем.
        }
      }
    };
    visit(body);
    return names;
  }

  /** Apply the return-coverage policy to a function with no return annotation. */
  private checkReturnPolicy(decl: A.FunctionDecl): void {
    const policy: ReturnCheckPolicy = this.options.returnCheck ?? (this.options.strict ? "error" : "warn");
    if (policy === "off") return;

    const hasAnyReturn = bodyHasReturn(decl.body);
    if (!hasAnyReturn) {
      this.reportReturn(policy, decl.span, `Функция "${decl.name}" не содержит Возврат и возвращает Неопределено`, "W3010", "E3010");
      return;
    }
    if (!bodyAlwaysReturns(decl.body)) {
      this.reportReturn(
        policy,
        decl.span,
        `Функция "${decl.name}" не возвращает значение во всех ветках`,
        "W3011",
        "E3011",
      );
    }
  }

  private reportReturn(policy: ReturnCheckPolicy, span: Span, message: string, warnCode: string, errCode: string): void {
    if (policy === "error") {
      this.diagnostics.error(span, message, errCode);
    } else if (policy === "warn") {
      this.diagnostics.warning(span, message, warnCode);
    }
  }

  private makeTypeParamEnv(names: string[]): Map<string, T.TypeParamType> {
    const env = new Map<string, T.TypeParamType>();
    for (const n of names) env.set(n.toLowerCase(), { kind: "TypeParam", name: n });
    return env;
  }


  private checkStatement(stmt: A.Statement): void {
    switch (stmt.kind) {
      case "NestedRoutine": {
        // Выносится эмиттером на уровень модуля. Для проверки — регистрируем
        // сигнатуру и проверяем тело; захват внешних имён запрещён (вариант A).
        const d = stmt.routine;
        this.routines.set(d.name.toLowerCase(), {
          name: d.name,
          params: this.resolveParamTypes(d.params, d.typeParams),
          ...(() => {
            const { min, max } = paramBounds(d.params);
            return { minParams: min, maxParams: max };
          })(),
          returnType:
            d.kind === "FunctionDecl" ? (d.returnType ? this.resolveRoutineReturn(d) : undefined) : undefined,
          isFunction: d.kind === "FunctionDecl",
          typeParams: d.typeParams,
          span: d.span,
          decl: d,
        });
        this.checkCaptures(d, stmt);
        this.checkRoutine(d);
        return;
      }
      case "LocalTypeAlias": {
        const key = stmt.name.toLowerCase();
        const prev = this.typeAliases.get(key);
        if (prev) {
          this.diagnostics.error(
            stmt.span,
            `Повторное объявление типа "${stmt.name}" (уже объявлен на строке ${prev.decl.span.start.line})`,
            "E3083",
          );
          return;
        }
        this.typeAliases.set(key, {
          decl: { kind: "TypeAliasDecl", name: stmt.name, typeParams: stmt.typeParams, type: stmt.type, span: stmt.span },
          params: stmt.typeParams,
        });
        return;
      }
      case "VarDeclStatement": {
        const declared = stmt.type ? this.resolveType(stmt.type) : null;
        if (stmt.init) {
          const provisional = declared ?? T.ANY;
          this.declare(stmt.name, provisional, false, stmt.span);
          const b = this.lookup(stmt.name)!;
          const saved = b.type;
          if (declared) b.type = declared;
          // During the initializer the variable is not yet visible: a read of
          // its own name should resolve to a global function (e.g.
          // `Год: Число = Год(Дата())`), not to the being-declared local.
          const key = stmt.name.toLowerCase();
          this.scopes[this.scopes.length - 1]!.delete(key);
          const t = this.checkExpr(stmt.init);
          // `Выборка: Выборка<…> = Запрос.Выполнить().Выбрать()` — колонки
          // результата нужны и для последующих обращений к полям.
          this.noteQueryAssignment(
            { kind: "NameExpression", name: stmt.name, span: stmt.span },
            stmt.init,
            t,
          );
          this.scopes[this.scopes.length - 1]!.set(key, b);
          b.type = saved;
          const finalType = declared ? this.combineDeclared(declared, t) : t;
          if (declared) this.ensureAssignable(t, declared, stmt.init.span, `переменная "${stmt.name}"`);
          // For unannotated locals, the inferred (often more precise) type of
          // the initializer is authoritative; annotations only validate.
          b.type = declared ? declared : finalType;
          b.initialized = true;
          this.flow.vars.set(stmt.name.toLowerCase(), { type: finalType, assigned: true });
          // Report the variable's type (the declaration span covers `Имя: Тип`).
          this.options.onType?.(stmt.span, finalType);
          return;
        }
        const declType = declared ?? this.implicitAny(stmt.span, stmt.name);
        this.declare(stmt.name, declType, false, stmt.span);
        this.flow.vars.set(stmt.name.toLowerCase(), { type: declType, assigned: false });
        return;
      }
      case "AssignStatement": {
        // `Новый Запрос("ВЫБРАТЬ …")` — источник текста для этой и
        // последующих цепочек `Запрос.Выполнить().Выбрать().Поле`.
        this.noteQueryLiteral(stmt.value);
        const valueType = this.checkExpr(stmt.value);
        this.noteQueryAssignment(stmt.target, stmt.value, valueType);
        this.checkAssignmentTarget(stmt.target, valueType);
        if (stmt.target.kind === "NameExpression") {
          const key = stmt.target.name.toLowerCase();
          const b = this.lookup(stmt.target.name)!;
          // Повторное присваивание уточняющего типа (`Соответствие` →
          // `Соответствие<K, V>`, `Массив` → `Массив<T>`, пустая `Структура`
          // → с полями) сужает тип переменной.
          if (isRetypeNarrowing(valueType, b.type)) {
            b.type = valueType;
          } else if (this.compat && !isCompatibleSoft(valueType, b.type)) {
            // В режиме совместимости 1С переменная «набирает» типы: повторное
            // присваивание другого типа расширяет, а не нарушает.
            b.type = T.union([b.type, valueType]);
          }
          this.flow.vars.set(key, { type: b.type, assigned: true });
        }
        return;
      }
      case "LegacyVarDecl": {
        for (const n of stmt.names) {
          this.declare(n, T.ANY, true, stmt.span);
          this.flow.vars.set(n.toLowerCase(), { type: T.ANY, assigned: true });
        }
        return;
      }
      case "BreakStatement":
      case "ContinueStatement":
        if (this.loopDepth === 0) {
          this.diagnostics.error(stmt.span, "Оператор допустим только внутри цикла", "E3020");
        }
        this.flow.reachable = false;
        return;
      case "IfStatement": {
        this.checkIf(stmt);
        return;
      }
      case "WhileStatement": {
        const condType = this.checkExpr(stmt.condition);
        this.ensureAssignable(condType, T.BOOLEAN, stmt.condition.span, "условие цикла");
        const entry = cloneState(this.flow);
        const bodyNarrow = this.narrowState(stmt.condition, false);
        // Flow after the loop: either zero iterations (entry state) or one
        // full iteration. Variables assigned only inside the body are not
        // definitely assigned after the loop, which matches 1C semantics.
        const bodyEntry = cloneState(bodyNarrow);
        const saved = this.flow;
        this.flow = bodyNarrow;
        this.loopDepth++;
        this.loopStack.push({ canBreak: true, canContinue: true });
        this.checkBody(stmt.body);
        this.loopStack.pop();
        this.loopDepth--;
        const afterIter = this.flow.reachable ? this.flow : bodyEntry;
        this.flow = saved;
        const mergedWhile = mergeStates(entry, afterIter, T.union);
        mergedWhile.reachable = true;
        this.flow = mergedWhile;
        return;
      }
      case "ForStatement": {
        const fromT = this.checkExpr(stmt.from);
        const toT = this.checkExpr(stmt.to);
        this.ensureNumeric(fromT, stmt.from.span, "начало цикла");
        this.ensureNumeric(toT, stmt.to.span, "конец цикла");
        this.pushScope();
        this.declare(stmt.variable, T.NUMBER, true, stmt.span);
        const entry = cloneState(this.flow);
        const bodyEntry = cloneState(this.flow);
        this.loopDepth++;
        this.loopStack.push({ canBreak: true, canContinue: true });
        this.checkBody(stmt.body);
        this.loopStack.pop();
        this.loopDepth--;
        this.popScope();
        const afterIter = this.flow.reachable ? this.flow : bodyEntry;
        this.flow = mergeStates(entry, afterIter, T.union);
        this.flow.reachable = true;
        return;
      }
      case "ForEachStatement": {
        const collT = this.checkExpr(stmt.collection);
        const elem = this.elementType(collT);
        // `Для Каждого … Из <не коллекция>` (например, `Из 1`): обход невозможен.
        if (collT.kind !== "Any" && collT.kind !== "Unknown" && !isIterableType(collT)) {
          const msg = `Для Каждого: значение типа ${T.typeToString(collT)} не является коллекцией`;
          if (this.compat && !this.options.strict) this.diagnostics.warning(stmt.collection.span, msg, "W3102");
          else this.diagnostics.error(stmt.collection.span, msg, "E3014");
        }
        this.pushScope();
        this.declare(stmt.variable, elem, true, stmt.span);
        const entry = cloneState(this.flow);
        const bodyEntry = cloneState(this.flow);
        this.loopDepth++;
        this.loopStack.push({ canBreak: true, canContinue: true });
        this.checkBody(stmt.body);
        this.loopStack.pop();
        this.loopDepth--;
        this.popScope();
        const afterIter = this.flow.reachable ? this.flow : bodyEntry;
        this.flow = mergeStates(entry, afterIter, T.union);
        this.flow.reachable = true;
        return;
      }
      case "ReturnStatement": {
        if (!this.currentIsFunction) {
          if (stmt.value) this.diagnostics.error(stmt.span, "Процедура не может возвращать значение", "E3021");
          this.flow.reachable = false;
          return;
        }
        const t = stmt.value ? this.checkExpr(stmt.value) : T.UNDEFINED;
        this.ensureAssignable(t, this.currentReturnType, stmt.span, "возвращаемое значение");
        this.flow.reachable = false;
        return;
      }
      case "TryStatement": {
        const entry = cloneState(this.flow);
        this.withFlow(cloneState(entry), () => this.checkBody(stmt.tryBody));
        const afterTry = this.flow;
        this.withFlow(entry, () => this.checkBody(stmt.catchBody));
        const afterCatch = this.flow;
        // Merge: try may complete or throw into catch; both paths continue.
        const merged = mergeStates(
          { ...afterTry, reachable: true },
          { ...afterCatch, reachable: true },
          T.union,
        );
        this.flow = merged;
        return;
      }
      case "CallStatement":
        // `Запрос.УстановитьТекст("ВЫБРАТЬ …")` — колонки по литералу.
        if (stmt.call.kind === "CallExpression" && stmt.call.callee.kind === "PropertyAccessExpression") {
          const method = stmt.call.callee.property.toLowerCase();
          if (method === "установитьтекст" || method === "установитьпараметр") {
            const arg = stmt.call.args[0];
            if (arg && arg.kind === "StringLiteral" && QUERY_LITERAL_RE.test(arg.value)) {
              this.noteQueryText(arg.value);
            }
          }
        }
        this.checkExpr(stmt.call);
        return;
    }
  }

  private loopDepth = 0;
  private flow: FlowState = makeState();
  /** Loop stack: body-exit kinds relevant for flow merging. */
  private readonly loopStack: { canBreak: boolean; canContinue: boolean }[] = [];

  private checkBody(body: A.Statement[]): void {
    let reportedUnreachable = false;
    for (const s of body) {
      // Объявления не «выполняются»: вложенная функция/тип не прерывает
      // поток и не является недостижимым кодом.
      if (s.kind === "NestedRoutine" || s.kind === "LocalTypeAlias") {
        this.checkStatement(s);
        continue;
      }
      if (!this.flow.reachable) {
        if (!reportedUnreachable) {
          this.diagnostics.warning(s.span, "Недостижимый код", "W3060");
          reportedUnreachable = true;
        }
        continue;
      }
      this.checkStatement(s);
    }
  }

  private checkIf(stmt: A.IfStatement): void {
    interface BranchResult {
      state: FlowState;
      exits: boolean;
      /** Name of the `Иначе` fall-through state (used for merge). */
      fall: boolean;
    }
    const results: BranchResult[] = [];
    let running = cloneState(this.flow);
    let elseResult: FlowState | null = null;

    for (let i = 0; i < stmt.branches.length; i++) {
      const branch = stmt.branches[i]!;
      const condState = this.narrowStateFrom(running, branch.condition, false);
      const condT = this.withFlow(condState, () => this.checkExpr(branch.condition));
      // Условие — Булево: `Если 1 Тогда` — ошибка/предупреждение (как в `Пока`).
      this.ensureAssignable(condT, T.BOOLEAN, branch.condition.span, "условие");

      const saved = this.flow;
      const bodyState = this.narrowStateFrom(running, branch.condition, false);
      this.flow = bodyState;
      const entry = cloneState(bodyState);
      this.checkBody(branch.body);
      // `Если Р.Получить(Ключ) = Неопределено Тогда Р.Вставить(Ключ, …)
      //   КонецЕсли` — после ветки (и во `Иначе`) `Р.Получить(Ключ)` уже не
      // `Неопределено`: в ветке `Тогда` ключ вставлен.
      const guarded = this.guardedCallsOfIf(stmt, branch, entry, branch.condition);
      if (this.flow.reachable) {
        const bodyStateAfter = this.applyGuardedTypes(cloneState(this.flow), guarded);
        results.push({ state: bodyStateAfter, exits: false, fall: true });
      } else {
        results.push({ state: entry, exits: true, fall: true });
      }
      this.flow = saved;

      // The continuation of the `ИначеЕсли` chain is the cumulative
      // conjunction of the negations of all preceding conditions. Apply each
      // next condition's narrowing on top of the already-narrowed state.
      running = this.applyGuardedTypes(this.narrowStateFrom(running, branch.condition, true), guarded);
    }

    if (stmt.elseBody) {
      const saved = this.flow;
      this.flow = cloneState(running);
      this.checkBody(stmt.elseBody);
      elseResult = this.flow.reachable ? this.flow : null;
      this.flow = saved;
    } else {
      elseResult = running;
    }

    const falling = results.filter((r) => !r.exits).map((r) => r.state);
    if (elseResult) falling.push(elseResult);

    if (falling.length === 0) {
      this.flow = { vars: new Map(), reachable: false };
      return;
    }
    let merged = cloneState(falling[0]!);
    for (let i = 1; i < falling.length; i++) {
      merged = mergeStates(merged, falling[i]!, T.union);
    }
    merged.reachable = true;
    this.flow = merged;
  }

  /**
   * Guard-сужение: `Если X = Неопределено Тогда Объект.Вставить(Арг, …)
   * КонецЕсли`, где `X` — вызов `Объект.Получить(Арг)` (тот же нормализованный
   * ключ). Возвращает пары «ключ вызова → тип без `Неопределено`».
   * Пусто — если в ветке `Тогда` нет `Вставить` с тем же ключом или условие
   * не `= Неопределено` для вызова.
   */
  private guardedCallsOfIf(
    stmt: A.IfStatement,
    branch: A.IfBranch,
    entry: FlowState,
    cond: A.Expr,
  ): Map<string, T.Type> {
    void stmt;
    const out = new Map<string, T.Type>();
    // Только простое `X = Неопределено` (не `Или`/`И`/отрицание) — иначе
    // гарантий нет.
    if (cond.kind !== "BinaryExpression" || cond.operator !== "=") return out;
    const call =
      cond.left.kind === "UndefinedLiteral"
        ? cond.right
        : cond.right.kind === "UndefinedLiteral"
          ? cond.left
          : null;
    if (!call || call.kind !== "CallExpression") return out;
    const key = callPathOf(call);
    if (!key) return out;
    // В ветке `Тогда` должен быть `Объект.Вставить(Арг, …)` с тем же ключом.
    if (!bodyInsertsKey(branch.body, key)) return out;
    // Тип значения `Получить` до сужения (в state входа в ветку).
    const before = this.withFlow(cloneState(entry), () => this.checkExpr(call));
    const narrowed = removeUndefined(before);
    if (narrowed.kind !== "Never") out.set(key, narrowed);
    return out;
  }

  /** Занести guard-сужение в paths состояния (перекрывает прежнее сужение). */
  private applyGuardedTypes(state: FlowState, guarded: Map<string, T.Type>): FlowState {
    if (guarded.size === 0) return state;
    const paths = new Map(state.paths ?? []);
    for (const [k, t] of guarded) paths.set(k, { type: t, assigned: true });
    if (paths.size > 0) state.paths = paths;
    return state;
  }

  /** Narrow from an explicit base state (used for `ИначеЕсли` chains). */
  private narrowStateFrom(base: FlowState, cond: A.Expr, negate: boolean): FlowState {
    const saved = this.flow;
    this.flow = cloneState(base);
    const result = this.narrowState(cond, negate);
    this.flow = saved;
    return result;
  }

  /** Build a narrowed state from a condition evaluated in the current state. */
  private narrowState(cond: A.Expr, negate: boolean): FlowState {
    const state = cloneState(this.flow);
    const env = new Map<string, T.Type>();
    const envPaths = new Map<string, T.Type>();
    // Narrow against the flow-narrowed type (not the declared type) so that
    // `ИначеЕсли` chains accumulate.
    const narrowedTypes = new Map<string, T.Type>();
    for (const [k, v] of state.vars) narrowedTypes.set(k, v.type);
    this.narrowInto(cond, env, negate, narrowedTypes, envPaths);
    for (const [k, t] of env) {
      const v = state.vars.get(k);
      if (v) state.vars.set(k, { type: t, assigned: v.assigned });
    }
    if (envPaths.size > 0) {
      const paths = new Map(state.paths ?? []);
      for (const [k, t] of envPaths) paths.set(k, { type: t, assigned: true });
      state.paths = paths;
    }
    return state;
  }

  /**
   * Поток, суженный условием `expr = Неопределено` (negate=false) или
   * `expr <> Неопределено` (negate=true). Используется коалесценцией.
   */
  private narrowStateByUndefined(expr: A.Expr, nonUndefined: boolean): FlowState {
    const undefinedCond: A.Expr = {
      kind: "BinaryExpression",
      operator: "=",
      left: expr,
      right: { kind: "UndefinedLiteral", span: expr.span },
      span: expr.span,
    };
    return this.narrowState(undefinedCond, !nonUndefined);
  }

  /** Тип пути `Объект.Свойство` в текущем потоке (без сужения). */
  private pathType(path: string): T.Type | undefined {
    const state = this.flow.paths?.get(path);
    if (state) return state.type;
    return undefined;
  }

  private withFlow<T>(state: FlowState, fn: () => T): T {
    const saved = this.flow;
    this.flow = state;
    try {
      return fn();
    } finally {
      this.flow = saved;
    }
  }

  private withEnvironment(env: Map<string, T.Type>, fn: () => void): void {
    this.pushScope();
    for (const [k, v] of env) this.scopes[this.scopes.length - 1]!.set(k, { name: k, type: v, initialized: true });
    fn();
    this.popScope();
  }

  private checkAssignmentTarget(target: A.LValue, valueType: T.Type): void {
    if (target.kind === "NameExpression") {
      const b = this.lookup(target.name);
      if (!b) {
            this.declare(target.name, valueType, true, target.span);
        // Observe the freshly declared variable so hover works on the LHS.
        this.options.onType?.(target.span, valueType);
      } else {
        // В режиме совместимости 1С переменная «набирает» типы: повторное
        // присваивание другого типа расширяет, а не нарушает. Проверяем
        // присваивание (предупреждение) и расширяем тип переменной.
        // Сравниваем с ЯВНЫМ типом: `b.type` может быть `Любой` (переменная
        // без аннотации), а нам нужно ловить только конфликт известных типов.
        const soft = this.compat && isKnownConflict(valueType, b.type);
        this.ensureAssignable(valueType, b.type, target.span, `переменная "${target.name}"`);
        if (isRetypeNarrowing(valueType, b.type)) b.type = valueType;
        else if (soft) b.type = T.union([b.type, valueType]);
        // A bare `X = ...` may *retype* the variable (implicit declaration or
        // an unannotated first assignment). Such a widening is what makes
        // `Сумма = Неопределено; Сумма = Сумма + 1` catchable — report the
        // target's post-assignment type.
        const observed = this.flow.vars.get(target.name.toLowerCase())?.type ?? valueType;
        this.options.onType?.(target.span, observed);
      }
      // Definite-assignment is tracked in the flow state, not the scope
      // binding: `b.initialized` must stay false for locals declared without an
      // initializer, otherwise the read-before-assign check is defeated.
      const key = target.name.toLowerCase();
      const prev = this.flow.vars.get(key);
      this.flow.vars.set(key, { type: prev?.type ?? b?.type ?? valueType, assigned: true });
      return;
    }
    if (target.kind === "PropertyAccessExpression") {
      const objT = this.checkExpr(target.object);
      this.checkPropertyWrite(objT, target.property, valueType, target.span);
      return;
    }
    const objT = this.checkExpr(target.object);
    const idxT = this.checkExpr(target.index);
    if (collectionName(objT) === "массив") {
      this.ensureAssignable(idxT, T.NUMBER, target.index.span, "индекс массива");
    }
    return;
  }

  /**
   * Type of `obj.prop`, or `null` when the member is unknown. Struct fields
   * and platform/built-in properties are supported.
   */
  // ===== результаты запросов =====

  /**
   * Подсказки типов для текстов запросов из объявлений:
   *   `Тип ТекстХ = ТекстЗапроса<Колонки>;` + `#1c ТекстХ = ТекстХ;`
   * — затем `Запрос.Текст = ТекстХ` и `Запрос.Выполнить()` получают колонки.
   * Проверяется только текущая routine: подсказки не должны течь между ними.
   */
  private scanQueryTextHint(routine: A.FunctionDecl | A.ProcedureDecl): void {
    if (!this.options.queryColumns) return;
    const visit = (stmts: A.Statement[]): void => {
      for (const s of stmts) {
        if (s.kind === "AssignStatement") {
          // Литералы запросов: `Запрос.Текст = "ВЫБРАТЬ …"` и
          // `Запрос = Новый Запрос("ВЫБРАТЬ …")` — запоминаем для редактора и
          // для проверки полей выборки.
          const v0 = s.value;
          const literal =
            v0.kind === "StringLiteral"
              ? v0.value
              : v0.kind === "NewExpression" && v0.typeName.join(".").toLowerCase() === "запрос" && v0.args[0]?.kind === "StringLiteral"
                ? (v0.args[0] as A.StringLiteral).value
                : null;
          const qvar =
            s.target.kind === "NameExpression"
              ? s.target.name
              : s.target.kind === "PropertyAccessExpression" &&
                  s.target.property.toLowerCase() === "текст" &&
                  s.target.object.kind === "NameExpression"
                ? s.target.object.name
                : null;
          if (literal !== null && qvar !== null && QUERY_LITERAL_RE.test(literal)) {
            this.rememberQuery(literal, qvar.toLowerCase(), v0.span);
          }
          const t = s.target;
          // `Запрос = Новый Запрос("ВЫБРАТЬ …")` — текст прямо в конструкторе.
          if (t.kind === "NameExpression" && s.value.kind === "NewExpression") {
            const text = s.value.args[0];
            if (
              s.value.typeName.join(".").toLowerCase() === "запрос" &&
              text &&
              text.kind === "StringLiteral" &&
              QUERY_LITERAL_RE.test(text.value)
            ) {
              let cols: ResultColumn[] = [];
              try {
                cols = this.options.queryColumns?.(text.value).columns ?? [];
              } catch {
                cols = [];
              }
              const struct = this.queryColumnsToStructTyped(cols);
              if (struct) this.queryTextVars.set(`$${t.name.toLowerCase()}`, struct);
            }
          }
          if (
            t.kind === "PropertyAccessExpression" &&
            t.property.toLowerCase() === "текст" &&
            t.object.kind === "NameExpression" &&
            s.value.kind === "NameExpression"
          ) {
            const hint = this.queryTextTypes.get(s.value.name.toLowerCase());
            if (hint) this.queryTextVars.set(t.object.name.toLowerCase(), hint);
          }
          // `Результат = Запрос.Выполнить()` и `Выборка = Результат.Выбрать()`:
          // колонки известны, раз известен текст запроса.
          if (t.kind === "NameExpression" && s.value.kind === "CallExpression") {
            const cols = this.resultColumnsOfCall(s.value);
            if (cols) this.queryResultVars.set(t.name.toLowerCase(), cols);
          }
        }
        if (s.kind === "IfStatement") {
          for (const b of s.branches) visit(b.body);
          if (s.elseBody) visit(s.elseBody);
        } else if (s.kind === "TryStatement") {
          visit(s.tryBody);
          visit(s.catchBody);
        } else if (s.kind === "WhileStatement" || s.kind === "ForStatement" || s.kind === "ForEachStatement") {
          visit(s.body);
        } else if (s.kind === "NestedRoutine") {
          visit(s.routine.body);
        }
      }
    };
    visit(routine.body);
  }

  /**
   * Литерал запроса при `Запрос.Текст = "ВЫБРАТЬ …"`: колонки вычисляются
   * по декларациям (`buildMetadataModel`), если редактор их передал.
   */
  /**
   * Строковый литерал или склейка литералов (`"…" + "…"`), как их видит
   * AST для многострочного текста запроса. `null` — если выражение не константа.
   */
  private stringConcatOf(e: A.Expr): string | null {
    if (e.kind === "StringLiteral") return e.value.replace(/""/g, '"');
    if (e.kind === "BinaryExpression" && e.operator === "+") {
      const left = this.stringConcatOf(e.left);
      const right = this.stringConcatOf(e.right);
      return left === null || right === null ? null : left + right;
    }
    return null;
  }

  /**
   * `Новый Запрос("ВЫБРАТЬ …")` без присваивания (`Запрос.Выполнить().Выбрать()`
   * в цепочке): колонки текста запоминаются по самому литералу.
   */
  private noteQueryLiteral(value: A.Expr): void {
    if (value.kind !== "NewExpression") return;
    if (!value.typeName.join(".").toLowerCase().endsWith("запрос")) return;
    const text = value.args[0];
    if (!text || text.kind !== "StringLiteral") return;
    if (!QUERY_LITERAL_RE.test(text.value)) return;
    const existing = this.queryTextVars.get(`$${text.value}`);
    if (existing) return;
    let columns: ResultColumn[] = [];
    try {
      columns = this.options.queryColumns?.(text.value).columns ?? [];
    } catch {
      return;
    }
    const cols = this.queryColumnsToStructTyped(columns);
    if (!cols) return;
    this.queryTextVars.set(`$${text.value}`, cols);
  }

  /**
   * Текст запроса по литералу (аргумент `УстановитьТекст`): колонки —
   * для цепочек `Запрос.Выполнить().Выбрать().Поле` и hover.
   */
  private noteQueryText(text: string): void {
    if (this.queryTextVars.has(`$${text}`)) return;
    let columns: ResultColumn[] = [];
    try {
      columns = this.options.queryColumns?.(text).columns ?? [];
    } catch {
      return;
    }
    const cols = this.queryColumnsToStructTyped(columns);
    if (cols) this.queryTextVars.set(`$${text}`, cols);
  }

  private rememberQuery(text: string, queryVar: string, span: Span): void {
    if (!this.options.queryColumns) return;
    let columns: ResultColumn[] = [];
    try {
      columns = this.options.queryColumns(text).columns ?? [];
    } catch {
      return;
    }
    const known = columns.some((c) => c.type.kind !== "dynamic");
    if (!known) return;
    const cols = this.queryColumnsToStructTyped(columns);
    if (!cols) return;
    this.queriesWithTypes.push({ text, queryVar, columns, span });
    // Переменная запроса (`$запрос`): и `Новый Запрос("…")`, и `Запрос.Текст = "…"`.
    this.queryTextVars.set(`$${queryVar}`, cols);
    this.textLabels.set(queryVar, `ТекстЗапроса_${queryTypeName(this.fileName, span.start.line)}`);
  }

  /** Тип текста для `Запрос.Текст`, если переменной запроса известен текст. */
  private queryTextForMember(e: A.PropertyAccessExpression): T.Type | null {
    if (e.property.toLowerCase() !== "текст") return null;
    // `Запрос.Текст` после `ТекстЗапроса<…>`, и текст из `Новый Запрос("…")`.
    let hint: T.StructType | undefined;
    if (e.object.kind === "NameExpression") {
      hint = this.queryTextVars.get(e.object.name.toLowerCase()) ?? this.queryTextVars.get(this.queryKeyOfExpr(e.object));
    }
    if (!hint && e.object.kind === "NewExpression") hint = this.queryTextOfNewQuery(e.object) ?? undefined;
    if (!hint) return null;
    return { kind: "QueryResult", name: "ТекстЗапроса", columns: hint };
  }

  /** Тип результата известных колонок по имени метода (`выбрать`, `выгрузить`). */
  private queryResultOf(method: string, columns: T.StructType | null): T.Type | null {
    if (!columns) return null;
    const m = method.toLowerCase();
    if (m === "выполнить" || m === "выполнитьпакет") return { kind: "QueryResult", name: "РезультатЗапроса", columns };
    if (m === "выбрать") return { kind: "QueryResult", name: "ВыборкаИзРезультатаЗапроса", columns };
    if (m === "выгрузить") return { kind: "QueryResult", name: "ТаблицаЗначений", columns };
    return null;
  }

  /**
   * `Запрос.Выполнить()` → `РезультатЗапроса<{…}>`, если текст этого запроса
   * известен. Иначе `null` (проверка платформенными объявлениями).
   */
  private queryCallType(callee: A.PropertyAccessExpression): T.Type | null {
    const method = callee.property.toLowerCase();
    const columns = this.queryColumnsOf(callee.object);
    if (!columns) return null;
    if (method === "выполнить" || method === "выполнитьпакет") {
      return { kind: "QueryResult", name: "РезультатЗапроса", columns };
    }
    return null;
  }

  /**
   * Методы результата с известными колонками: `Выбрать()` → `Выборка<…>`,
   * `Выгрузить()` → `ТаблицаЗначений<…>`. Для остальных — `null`.
   */
  private evolveQueryCall(callee: A.PropertyAccessExpression, recvT: T.Type): T.Type | null {
    if (recvT.kind !== "QueryResult") return null;
    const method = callee.property.toLowerCase();
    const resultKind = recvT.name.toLowerCase();
    if (resultKind === "результатзапроса" && method === "выбрать") {
      return { kind: "QueryResult", name: "ВыборкаИзРезультатаЗапроса", columns: recvT.columns };
    }
    if (resultKind === "результатзапроса" && method === "выгрузить") {
      return { kind: "QueryResult", name: "ТаблицаЗначений", columns: recvT.columns };
    }
    return null;
  }

  /**
   * Колонки вызова над запросом/результатом: `Запрос.Выполнить()` (текст
   * известен), `Результат.Выбрать()`/`.Выгрузить()` и цепочки из них.
   */
  private resultColumnsOfCall(call: A.CallExpression): T.StructType | null {
    if (call.callee.kind !== "PropertyAccessExpression") return null;
    const callee = call.callee;
    const method = callee.property.toLowerCase();
    if (method.endsWith("параметр")) return null;
    // `X.Метод()`: колонки у `X` — результат или известный текст его запроса.
    let owner: T.StructType | null = null;
    const obj = callee.object;
    if (obj.kind === "CallExpression") {
      owner = this.resultColumnsOfCall(obj);
    } else if (obj.kind === "NameExpression") {
      owner = this.queryResultVars.get(obj.name.toLowerCase()) ?? null;
      // Текст запроса — только у `Выполнить`; остальные методы запроса
      // (`УстановитьПараметр`) колонки не несут.
      if (!owner && method.startsWith("выполнить")) {
        owner = this.queryTextVars.get(this.queryKeyOfExpr(obj)) ?? this.queryTextVars.get(obj.name.toLowerCase()) ?? null;
      }
    } else if (obj.kind === "NewExpression") {
      // `Новый Запрос("ВЫБРАТЬ …").Выполнить()` — текст прямо в конструкторе.
      owner = this.queryTextOfNewQuery(obj) ?? null;
    }
    if (!owner) return null;
    if (method.startsWith("выполнить") || method === "выбрать" || method === "выгрузить") return owner;
    return null;
  }

  /** Ключ текста запроса в `queryTextVars`: `Запрос` → `$запрос`. */
  private queryKeyOfExpr(e: A.Expr): string {
    return `$${e.kind === "NameExpression" ? e.name.toLowerCase() : ""}`;
  }

  /** `Новый Запрос("ВЫБРАТЬ …")` → колонки текста. */
  private queryTextOfNewQuery(e: A.NewExpression): T.StructType | null {
    if (!e.typeName.join(".").toLowerCase().endsWith("запрос")) return null;
    const text = e.args[0];
    if (!text || text.kind !== "StringLiteral") return null;
    this.noteQueryLiteral(e);
    return this.queryTextVars.get(`$${text.value}`) ?? null;
  }

  /** Колонки результата у выражения (`Результат`, `Выборка`, …). */
  private queryColumnsOf(object: A.Expr): T.StructType | null {
    if (object.kind === "NameExpression") {
      const key = object.name.toLowerCase();
      return this.queryResultVars.get(key) ?? this.queryTextVars.get(this.queryKeyOfExpr(object)) ?? this.queryTextVars.get(key) ?? null;
    }
    if (object.kind === "NewExpression") return this.queryTextOfNewQuery(object);
    return null;
  }

  /**
   * Запоминание при присваивании:
   *   `Запрос.Текст = <текст с типом ТекстЗапроса<…>>` → колонки у `Запрос`;
   *   `Результат = Запрос.Выполнить()`, `Выборка = Результат.Выбрать()` →
   *   колонки у результата и у промежуточного звена (`Результат`).
   */
  private noteQueryAssignment(target: A.LValue, value: A.Expr, valueType: T.Type): void {
    if (target.kind === "PropertyAccessExpression") {
      if (target.property.toLowerCase() !== "текст") return;
      if (target.object.kind !== "NameExpression") return;
      const queryVar = target.object.name.toLowerCase();
      // Явный `Текст` важнее текста в конструкторе, но только когда его
      // значение известно статически; иначе (текст собирается) — снимаем.
      if (valueType.kind === "QueryResult" || value.kind === "StringLiteral") {
        this.queryTextVars.delete(this.queryKeyOfExpr(target.object));
      }
      if (value.kind === "StringLiteral") {
        // `Запрос.Текст = "многострочный литерал"` — в AST это несколько
        // строковых литералов, склеенных `+`. Собираем склейку.
        const text = this.stringConcatOf(value);
        if (text !== null && QUERY_LITERAL_RE.test(text)) {
          this.queryTextVars.delete(queryVar);
          this.textLabels.delete(queryVar);
          this.rememberQuery(text, queryVar, value.span);
          return;
        }
        // `Запрос.Текст = "ВЫБРАТЬ …"` — новая метка текста.
        if (QUERY_LITERAL_RE.test(value.value)) {
          this.queryTextVars.delete(queryVar);
          this.textLabels.delete(queryVar);
          this.rememberQuery(value.value, queryVar, value.span);
        }
        // Собственный текст запроса доступен под именем переменной (`Запрос`).
        if (this.queryTextVars.has(`$${queryVar}`)) {
          this.queryTextVars.set(queryVar, this.queryTextVars.get(`$${queryVar}`)!);
        }
        return;
      }
      if (valueType.kind === "QueryResult") {
        this.queryTextVars.set(this.queryKeyOfExpr(target.object), valueType.columns);
      } else if (value.kind === "NameExpression" && this.queryTextTypes.has(value.name.toLowerCase())) {
        // `Запрос.Текст = ТекстОстатков` из объявлений (`ТекстЗапроса<…>`).
        this.queryTextVars.set(this.queryKeyOfExpr(target.object), this.queryTextTypes.get(value.name.toLowerCase())!);
      } else {
        // Текст пришёл неотслеживаемым путём — метка (и подсказки) снимаются.
        this.queryTextVars.delete(queryVar);
        this.queryTextVars.delete(this.queryKeyOfExpr(target.object));
        this.textLabels.delete(queryVar);
      }
      return;
    }
    if (target.kind !== "NameExpression") return;

    // Цепочки вызовов: `Запрос.Выполнить().Выбрать()` — сначала внешний метод,
    // затем внутренний; колонки одинаковы.
    // `Запрос.Выполнить().Выбрать()`, `Новый Запрос("…").Выполнить()`:
    // все имена и литералы цепочки получают колонки результата.
    const chainTargets = (e: A.Expr): string[] => {
      if (e.kind === "CallExpression" && e.callee.kind === "PropertyAccessExpression") {
        const obj = e.callee.object;
        const own = obj.kind === "NameExpression" ? [obj.name] : [];
        const args = obj.kind === "NewExpression" ? obj.args.filter((a) => a.kind === "StringLiteral").map((a) => `$${a.value}`) : [];
        return [...own, ...args, ...chainTargets(obj)];
      }
      return [];
    };
    const cols =
      value.kind === "CallExpression"
        ? this.resultColumnsOfCall(value)
        : valueType.kind === "QueryResult"
          ? valueType.columns
          : null;
    if (!cols) {
      // Присвоено что-то иное — прежние колонки этой переменной недействительны.
      this.queryResultVars.delete(target.name.toLowerCase());
      return;
    }
    this.queryResultVars.set(target.name.toLowerCase(), cols);
    for (const name of chainTargets(value)) this.queryResultVars.set(name.toLowerCase(), cols);
    // Колонки цепочки принадлежат ВЫРАЖЕНИЮ (`Запрос.Выполнить().Выбрать()`),
    // а не промежуточной переменной `Запрос`: её текст нужен для `Выполнить`.
    for (const name of chainTargets(value)) {
      if (name.toLowerCase() !== target.name.toLowerCase() && this.queryTextVars.has(`$${name.toLowerCase()}`)) {
        this.queryResultVars.delete(name.toLowerCase());
      }
    }
  }

  private propertyTypeFor(objT: T.Type, prop: string): T.Type | null {
    // `ТаблицаЗначений.Колонки` и прочие свойства платформенного объекта —
    // методические (не поля-колонки).
    if (objT.kind === "Struct") {
      const field = objT.fields.get(prop.toLowerCase());
      if (!field) return null;
      return field.optional ? T.union([field.type, T.UNDEFINED]) : field.type;
    }
    // Результат запроса: колонки известны — как у структуры.
    if (objT.kind === "QueryResult") {
      return queryColumnType(objT.columns, prop);
    }
    // Строка таблицы значений с известными колонками: поля-колонки.
    if (objT.kind === "Collection" && objT.name.toLowerCase() === "строкатаблицызначений" && objT.columns) {
      const field = objT.columns.fields.get(prop.toLowerCase());
      return field ? (field.optional ? T.union([field.type, T.UNDEFINED]) : field.type) : null;
    }
    // `ТаблицаЗначений` с известными колонками: `.Колонки` и т.п. — методы.
    // `Запрос` без известного текста: `Результат = Запрос.Выполнить()` и т.п.
    if (objT.kind === "Collection" && objT.name.toLowerCase() === "запрос") {
      const known = this.queryTextTypes.get(prop.toLowerCase());
      if (known) return { kind: "QueryResult", name: "РезультатЗапроса", columns: known };
    }
    if (objT.kind === "Collection" || objT.kind === "Generic") {
      const meth = methodsFor(objT).get(prop.toLowerCase());
      if (meth && isPropertySig(meth)) return meth.returnType;
      return null;
    }
    return null;
  }

  private checkPropertyWrite(objT: T.Type, prop: string, valueType: T.Type, span: Span): void {
    if (objT.kind === "Collection" && objT.name.toLowerCase() === "строкатаблицызначений" && objT.columns) {
      // Строка таблицы значений с известными колонками: опечатка в колонке —
      // ошибка (как у структуры с известным составом).
      const field = objT.columns.fields.get(prop.toLowerCase());
      if (!field) {
        this.diagnostics.error(
          span,
          `СтрокаТаблицыЗначений не содержит колонки "${prop}" (колонки: ${[...objT.columns.fields.values()].map((f) => f.name).join(", ") || "нет"})`,
          "E3032",
        );
        return;
      }
      if (field.type.kind !== "Any") this.ensureAssignable(valueType, field.type, span, `колонка "${prop}"`);
      return;
    }
    if (objT.kind === "Struct") {
      const field = objT.fields.get(prop.toLowerCase());
      if (!field) {
        // «Открытая» структура (`Новый Структура` + `.Вставить`) или compat-режим:
        // состав известен в рантайме — предупреждение, не ошибка.
        if (this.compat || objT.fields.size === 0 || this.structInsertKeys.size > 0) {
          this.diagnostics.warning(span, `Структура: поле "${prop}" задаётся в рантайме`, "W3081");
          return;
        }
        this.diagnostics.error(span, `Структура не содержит поля "${prop}"`, "E3030");
        return;
      }
      this.ensureAssignable(valueType, field.type, span, `поле "${prop}"`);
    }
  }

  // ===== expressions =====

  private checkExpr(e: A.Expr): T.Type {
    let observed = this.checkExprCore(e);
    // Guard-сужение вызова (`Если Р.Получить(К) = Неопределено Тогда
    // Р.Вставить(К, …) КонецЕсли` → после `КонецЕсли` тип без `Неопределено`).
    if (e.kind === "CallExpression") {
      const key = callPathOf(e);
      const narrowed = key ? this.flow.paths?.get(key) : undefined;
      if (narrowed) observed = narrowed.type;
    }

    // Поле выборки уже записано своим диапазоном — не перекрываем его
    // типом всего выражения (`Выборка.Артикул`).
    if (this.suppressTop === e) this.suppressTop = null;
    else this.options.onType?.(e.span, observed);
    return observed;
  }

  private checkExprCore(e: A.Expr): T.Type {
    switch (e.kind) {
      case "NumberLiteral":
        return T.NUMBER;
      case "StringLiteral":
        return T.STRING;
      case "DateLiteral":
        return T.DATE;
      case "BooleanLiteral":
        return T.BOOLEAN;
      case "UndefinedLiteral":
        return T.UNDEFINED;
      case "NullLiteral":
        return T.NULL;
      case "NameExpression": {
        const b = this.lookup(e.name);
        if (b) {
          const flowVar = this.flow.vars.get(e.name.toLowerCase());
          if (!b.initialized && !(flowVar?.assigned)) {
            if (this.options.strict) {
              this.diagnostics.error(e.span, `Переменная "${e.name}" используется до присваивания`, "E3040");
            } else {
              this.diagnostics.warning(e.span, `Переменная "${e.name}" используется до присваивания`, "W3040");
            }
          }
          // Use the flow-narrowed type when available.
          const effective = flowVar?.type ?? b.type;
          // Невыведенная переменная (нет аннотации и инициализатора): её
          // значение — «тёмная лошадка». Не ошибка (вне strict), но предупредим.
          if (effective.kind === "Any" && !this.sawAnyWarning.has(e.name.toLowerCase())) {
            this.sawAnyWarning.add(e.name.toLowerCase());
            this.diagnostics.warning(
              e.span,
              `Переменная "${e.name}" имеет невыведенный тип (Любой) — возможно, опечатка или пропущенная аннотация`,
              "W3090",
            );
          }
          // Перекрывает onType(e.span) в `checkExpr` (наблюдение уже записано).
          this.suppressTop = e;
          this.options.onType?.(e.span, effective);
          return effective;
        }
        const g = GLOBALS.get(e.name.toLowerCase());
        if (g) {
          return {
            kind: "Function",
            params: g.variadic ? null : g.params ?? [],
            returnType: g.returnType,
          };
        }
        // Встроенное перечисление платформы (`ВидГраницы.Включая`).
        const builtinEnum = builtinEnumType(e.name);
        if (builtinEnum) return builtinEnum;
        // Псевдоним-тип, использованный как значение: общий модуль
        // (`ОбщегоНазначенияКлиентСервер.Метод(…)` — `Тип X = Структура<{…}>`)
        // и т.п.
        {
          const alias = this.typeAliases.get(e.name.toLowerCase());
          if (alias && alias.params.length === 0) {
            const resolved = this.resolveAliasCached(alias.decl.name, alias.decl.type);
            if (resolved.kind !== "Any") return resolved;
          }
        }
        const routine = this.routines.get(e.name.toLowerCase());
        if (routine) {
          // Процедура значения не возвращает: используем её в выражении нельзя
          // (кроме случая, когда это callee вызова — это проверяет CallExpression).
          if (!routine.isFunction && !this.isCalleeOfCall(e)) {
            this.diagnostics.error(
              e.span,
              `"${e.name}" — процедура, а не функция: её нельзя использовать как значение`,
              "E3082",
            );
            return T.ANY;
          }
          const ret = this.ensureReturn(routine);
          if (ret) {
            return {
              kind: "Function",
              params: routine.params,
              returnType: ret,
              typeParams: routine.typeParams,
            };
          }
        }
        // Имя не найдено ни как переменная, ни как функция платформы/модуля,
        // ни как тип/коллекция метаданных — опечатка или необъявленная
        // переменная (`acc` вместо `Аккумулятор`). В `compat` — предупреждение
        // (в 1С есть глобальные переменные вне модели: `ЭтаФорма`,
        // `ПараметрыСеанса`, …), в `strict` — ошибка.
        if (this.isUnknownName(e) && !this.isCalleeOfCall(e)) {
          if (this.options.strict) {
            this.diagnostics.error(
              e.span,
              `Неизвестное имя "${e.name}" — не объявлено в области видимости`,
              "E3013",
            );
          } else {
            this.diagnostics.warning(
              e.span,
              `Неизвестное имя "${e.name}" — возможно, опечатка или не объявленная переменная`,
              "W3101",
            );
          }
        }
        return T.ANY;
      }
      case "CallExpression": {
        this.calleeStack.push(e.callee);
        let calleeT: T.Type;
        try {
          calleeT = this.checkExpr(e.callee);
        } finally {
          this.calleeStack.pop();
        }
        // `Справочники.X.Метод(...)` — вызов члена менеджера из деклараций.
        // Как и в `inferExprType`: каждая проверка пути должна видеть состав
        // менеджера, а не только ленивый вывод.
        if (e.callee.kind === "PropertyAccessExpression") {
          const manager = this.managerTypeFromCollection(e.callee.object) ?? this.managerOfCollectionObject(e.callee.object);
          if (manager && manager.kind === "Struct" && manager.fields.size > 0) {
            const member = this.structField(manager, e.callee.property);
            if (!member) {
              const bound = this.managerMemberBinding(e.callee.object, e.callee.property);
              if (bound) return bound;
            }
            if (member && member.kind === "Function") {
              if (member.typeParams && member.typeParams.length > 0) {
                const env = new Map<string, T.Type>();
                const params = member.params ?? [];
                for (let i = 0; i < Math.min(params.length, e.args.length); i++) {
                  this.unifyTypeVars(params[i]!, this.inferExprType(e.args[i]!), env);
                }
                return this.substituteTypeVars(member.returnType, env);
              }
              return member.returnType;
            }
          }
        }

        // Подсказки для лямбда-аргументов вычисляются по приёмнику вызова
        // до проверки аргументов (нужен тип коллекции).
        this.hintLambdaArgs(e, calleeT);
        const argTypes = e.args.map((a) => this.checkExpr(a));
        // Вызов процедуры (её имя в callee): проверяем аргументы по сигнатуре.
        if (e.callee.kind === "NameExpression") {
          const proc = this.routines.get(e.callee.name.toLowerCase());
          if (proc && !proc.isFunction) {
            if (argsOutOfRange(argTypes.length, proc)) {
              // В compat-режиме нестрого: у 1С-кода параметры часто опускаются.
              this.diagnostics.error(
                e.span,
                `Ожидалось аргументов: ${proc.params.length}, передано: ${argTypes.length}`,
                "E3050",
              );
            } else {
              for (let i = 0; i < Math.min(proc.params.length, argTypes.length); i++) {
                if (!proc.params[i] || !e.args[i]) continue;
                this.ensureAssignable(argTypes[i]!, proc.params[i]!, e.args[i]!.span, `аргумент ${i + 1}`);
              }
            }
            return T.UNDEFINED;
          }
          // Вызов неизвестного имени (`ПроверитьСклад(…)`, которого нет в модуле):
          // не переменная, не глобальная платформа, не процедура/функция модуля.
          // В `compat` — предупреждение (это может быть глобальная функция
          // платформы, которой нет в модели, или вызов из другого модуля),
          // в `strict` — ошибка (ловим опечатку в имени).
          if (this.unknownRoutineCall(e.callee)) {
            const name = e.callee.name;
            if (this.options.strict) {
              this.diagnostics.error(
                e.callee.span,
                `Неизвестная процедура/функция "${name}" — не объявлена в модуле`,
                "E3012",
              );
            } else {
              this.diagnostics.warning(
                e.callee.span,
                `Неизвестная процедура/функция "${name}" — возможно, опечатка или не объявлена в модуле`,
                "W3100",
              );
            }
            return T.ANY;
          }
        }

        if (calleeT.kind === "Function") {
          if (calleeT.typeParams && calleeT.typeParams.length > 0) {
            return this.checkGenericCall(calleeT, argTypes, e.span);
          }
          if (calleeT.params) this.checkCallArgs(calleeT.params, argTypes, e.span);
          return calleeT.returnType;
        }

        // Method call on a value: resolve receiver type.
        if (e.callee.kind === "PropertyAccessExpression") {
          const recvT = this.checkExpr(e.callee.object);
          // `Запрос.Выполнить()` — если текст этого запроса известен
          // (объявленный `#1c`-привязкой или присвоением), результат типизирован.
          // `Запрос.Выполнить()` → `РезультатЗапроса<{…}>`; `Результат.Выбрать()`
          // и `.Выгрузить()` дают `Выборка`/`ТаблицаЗначений` с теми же колонками.
          const qr = this.queryCallType(e.callee) ?? this.queryResultOf(e.callee.property, this.resultColumnsOfCall(e));
          if (qr) return qr;
          const evolved = this.evolveQueryCall(e.callee, recvT);
          if (evolved) return evolved;
          // `Выборка.Следующий()` и прочие методы результата — как у платформы.
          if (recvT.kind === "QueryResult") {
            const sig = methodsFor({ kind: "Collection", name: recvT.name }).get(e.callee.property.toLowerCase());
            if (sig) {
              this.checkCallArgsSig(sig, argTypes, e.span);
              return sig.returnType;
            }
            return T.ANY;
          }
          const meth = methodsFor(recvT).get(e.callee.property.toLowerCase());
          // Поле структуры, вызванное как метод (`С.Поле()` где `Поле` — число):
          // `methodsFor(Struct)` отдаёт поля как сигнатуры-значения без `params`.
          // Свойство — не функция: в 1С это ошибка времени исполнения.
          const isStructField = recvT.kind === "Struct" && recvT.fields.has(e.callee.property.toLowerCase());
          const isMethodLike = meth && (meth.params !== undefined || meth.specialize !== undefined || meth.variadic === true);
          if (meth && isPropertySig(meth) && !isStructField) {
            // A property accessed with a call: no arguments expected.
            this.checkCallArgs([], argTypes, e.span);
            return this.getObjectReturnOf(e.callee.property, recvT) ?? meth.returnType;
          }
          if (isStructField && !isMethodLike) {
            const field = this.propertyTypeFor(recvT, e.callee.property);
            if (field !== null && field.kind !== "Any" && field.kind !== "Unknown" && field.kind !== "Function") {
              const msg = `Свойство "${e.callee.property}" типа ${T.typeToString(field)} нельзя вызвать как метод`;
              if (this.compat && !this.options.strict) this.diagnostics.warning(e.span, msg, "W3106");
              else this.diagnostics.error(e.span, msg, "E3018");
              return T.ANY;
            }
          }
          if (meth) {
            const prop = e.callee.property.toLowerCase();
            // `Ссылка.ПолучитьОбъект()` → объект того же X из деклараций
            // (`#1c СправочникОбъект.X = XСсылка`) — с реквизитами и методами
            // вида (`Записать`, `Прочитать`, …).
            const gotObject = this.getObjectReturnOf(e.callee.property, recvT);
            if (gotObject) return gotObject;
            const canon = prop === "map" ? "отобразить" : prop === "filter" ? "отфильтровать" : prop === "reduce" ? "свернуть" : prop === "sort" ? "сортировать" : prop;
            if (meth.specialize && canon === "отобразить") {
              this.checkMapFunctionArg(argTypes, e.span);
            }
            // `Структура.Вставить("Поле", Значение)` — поля известны в рантайме,
            // состав меняется: не проверяем арность/типы по минимальной модели.
            // (Проверяем только ключ — он по правилам 1С должен быть
            // допустимым идентификатором.)
            if (this.isStructReceiver(recvT) && (prop === "вставить" || prop === "удалить")) {
              this.noteStructInsert(e.callee.object, e.args);
              this.checkCallArgsSig(meth, argTypes, e.span);
              return recvT;
            }
            // У `Структуры` вообще есть `Вставить`/`Удалить` (методы платформы,
            // в минимальной модели их нет) — не считаем их неизвестными.
            if (recvT.kind === "Struct" && this.isStructPlatformMethod(prop)) {
              this.noteStructInsert(e.callee.object, e.args);
              return recvT;
            }
            // `Таблица.Колонки.Добавить("Имя")` — запоминаем колонки таблицы.
            if (prop === "добавить" && e.callee.object.kind === "PropertyAccessExpression") {
              const ownerT = this.inferExprType(e.callee.object.object);
              const ownerName = collectionName(ownerT);
              if (
                ownerName === "таблицазначений" &&
                e.callee.object.property.toLowerCase() === "колонки" &&
                ownerT.kind === "Collection"
              ) {
                this.noteTableColumn(ownerT, e.args);
              }
            }
            // `Массив.Сортировать(compareFn)` — компаратор обязателен и
            // принимает ровно два элемента; без аргумента или с иной
            // функцией — ошибка (а не мягкое W3050, как у сигнатур платформы).
            if (canon === "сортировать" && e.args.length !== 1) {
              this.diagnostics.error(
                e.span,
                `Ожидалось аргументов: 1 (компаратор), передано: ${e.args.length}`,
                "E3050",
              );
              return T.ANY;
            }
            this.checkCallArgsSig(meth, argTypes, e.span);
            if (meth.specialize) {
              const specialized = meth.specialize(argTypes);
              if (specialized === null) {
                this.diagnostics.error(
                  e.span,
                  `Некорректный аргумент-функция для "${e.callee.property}"`,
                  "E3060",
                );
                return T.ANY;
              }
              return specialized;
            }
            return meth.returnType;
          }
          // Неизвестный член у известного типа — ошибка; у `Любой` —
          // предупреждение (динамика: метод может существовать в рантайме).
          this.reportUnknownMember(recvT, e.callee.property, e.span, true);
          return T.ANY;
        }
        // Вызов значения, которое не функция: `Ч()` где `Ч: Число`,
        // `С.Поле()` где `Поле` — число. В 1С это ошибка времени исполнения.
        // (calleeT === Function уже обработан выше — сюда попадают только
        // не-функции; `Любой`/`Неизвестный` — динамика, `Неопределено` — защитно.)
        if (e.callee.kind === "NameExpression" && calleeT.kind !== "Any" && calleeT.kind !== "Unknown") {
          const msg = `Значение "${e.callee.name}" типа ${T.typeToString(calleeT)} нельзя вызвать как функцию`;
          if (this.compat && !this.options.strict) this.diagnostics.warning(e.span, msg, "W3104");
          else this.diagnostics.error(e.span, msg, "E3016");
        }
        return T.ANY;
      }
      case "PropertyAccessExpression": {
        // `Справочники.X` (менеджер) и `Справочники.X.Метод` — из деклараций.
        const metaMapped = this.metaBindingType(e);
        if (metaMapped) {
          this.options.onType?.(e.span, metaMapped);
          return metaMapped;
        }
        // `Перечисления.X` — тип из деклараций конфигурации.
        const enumMapped = this.platformTypeForPath(e);
        if (enumMapped) {
          this.options.onType?.(e.span, enumMapped);
          return enumMapped;
        }
        // `ПеременнаяЗапроса.Текст` — известный тип текста (из объявления).
        const textHint = this.queryTextForMember(e);
        if (textHint) {
          this.options.onType?.(propertySpan(e.span, e.property), textHint);
          return textHint;
        }
        const objT = this.checkExpr(e.object);
        // Если это callee вызова (…), диагностику выдаст CallExpression.
        if (this.isCalleeOfCall(e)) return this.propertyTypeFor(objT, e.property) ?? T.ANY;
        // `Неопределено.Поле` допустим в защитном стиле: значение не читается,
        // сам доступ не является ошибкой (тип — `Неопределено`).
        if (objT.kind === "Undefined") {
          this.options.onType?.(propertySpan(e.span, e.property), T.UNDEFINED);
          return T.UNDEFINED;
        }
        // `Запрос.Выполнить().Выбрать().Поле`: колонки известны — тип из них,
        // а неизвестное поле это ошибка, не «открытость».
        if (objT.kind === "QueryResult") {
          const field = queryColumnType(objT.columns, e.property);
          if (field !== null) {
            this.options.onType?.(propertySpan(e.span, e.property), field);
            return field;
          }
          this.diagnostics.error(e.span, `Результат запроса не содержит колонки "${e.property}"`, "E3032");
          this.suppressTop = e;
          return T.ANY;
        }
        const fieldType = this.propertyTypeFor(objT, e.property);
        if (fieldType === null) {
          // В 1С `Строка.Длина` — это свойство/метод-значение; методы платформы
          // считаем доступными и через доступ к свойству.
          const member = methodsFor(objT).get(e.property.toLowerCase());
          if (member) {
            this.options.onType?.(propertySpan(e.span, e.property), member.returnType);
            return member.returnType;
          }
          this.reportUnknownMember(objT, e.property, e.span, false);
          return T.ANY;
        }
        // Сужение по пути из условия (`Если С.Скидка <> Неопределено …`).
        const path = propertyPathOf(e);
        const narrowedPath = path ? this.flow.paths?.get(path) : undefined;
        const effective: T.Type = narrowedPath ? narrowedPath.type : fieldType;
        // Record the property's own range so hover shows `Поле: Тип`, not the
        // whole `Объект.Поле` expression with the object's type.
        // Наблюдение — всегда, даже если верхнее выражение не пишется: иначе
        // `Сообщить(Склад.Наименование)` оставляет только тип `Сообщить`.
        this.options.onType?.(propertySpan(e.span, e.property), effective);
        return effective;
      }
      case "IndexAccessExpression": {
        const objT = this.checkExpr(e.object);
        const idxT = this.checkExpr(e.index);
        // collectionName() отдаёт имя в нижнем регистре (`массив`/`соответствие`).
        if (collectionName(objT) === "массив") {
          this.ensureAssignable(idxT, T.NUMBER, e.index.span, "индекс массива");
          return this.elementType(objT);
        }
        if (collectionName(objT) === "соответствие" && objT.kind === "Generic") {
          return T.union([objT.args[1] ?? T.ANY, T.UNDEFINED]);
        }
        // Индекс у чего угодно, кроме массива/соответствия (`Ч[0]`, `Строка[0]`).
        // В 1С строку/число индексировать нельзя — ошибка времени исполнения.
        if (objT.kind !== "Any" && objT.kind !== "Unknown" && objT.kind !== "Undefined") {
          const msg = `Значение типа ${T.typeToString(objT)} не поддерживает индексацию "[…]"`;
          if (this.compat && !this.options.strict) this.diagnostics.warning(e.span, msg, "W3103");
          else this.diagnostics.error(e.span, msg, "E3015");
        }
        return T.ANY;
      }
      case "NewExpression": {
        const typeName = e.typeName.join(".").toLowerCase();
        const argTypes = e.args.map((a) => this.checkExpr(a));
        // `Новый СправочникСсылка.X` / `Новый X` (псевдоним) — тип из
        // деклараций; реквизиты такого объекта проверяются статически.
        const meta = this.metaBindingOfParts(e.typeName) ?? this.typeNameFallback(e.typeName.join("."));
        if (meta) return meta;
        // Generic-аргументы: `Новый Массив<Число>()` → `Массив<Число>`.
        if (e.typeArgs && e.typeArgs.length > 0) {
          if (typeName === "массив") {
            if (argTypes.length > 0) this.ensureAssignable(argTypes[0]!, T.NUMBER, e.args[0]!.span, "размер массива");
            return { kind: "Generic", name: "Массив", args: [this.resolveType(e.typeArgs[0]!)] };
          }
          if (typeName === "соответствие") {
            return { kind: "Generic", name: "Соответствие", args: e.typeArgs.map((a) => this.resolveType(a)) };
          }
        }
        if (typeName === "массив") {
          if (argTypes.length > 0) this.ensureAssignable(argTypes[0]!, T.NUMBER, e.args[0]!.span, "размер массива");
          return { kind: "Collection", name: "Массив" };
        }
        if (typeName === "соответствие") {
          return { kind: "Collection", name: "Соответствие" };
        }
        if (typeName === "таблицазначений") {
          return { kind: "Collection", name: "ТаблицаЗначений" };
        }
        const platformObj = newObjectType(e.typeName);
        if (platformObj) return platformObj;
        if (typeName === "структура") {
          // `Новый Структура("А, Б", 1, 2)` — поля известны из литерала;
          // `Новый Структура` без аргументов — «открытая» структура
          // (состав задаётся `.Вставить(...)`).
          const fromLiteral = this.structFromArgs(e);
          if (fromLiteral) return fromLiteral;
          return { kind: "Struct", fields: new Map() };
        }
        // `Новый НеизвестныйТип` — конструктор несуществующего типа (опечатка
        // или тип платформы вне модели). В `compat` — предупреждение, т.к.
        // модель типов неполна; в `strict` — ошибка.
        const msg = `Неизвестный тип "${e.typeName.join(".")}" в конструкции "Новый"`;
        if (this.compat && !this.options.strict) this.diagnostics.warning(e.span, msg, "W3105");
        else this.diagnostics.error(e.span, msg, "E3017");
        return T.ANY;
      }
      case "UnaryExpression": {
        const t = this.checkExpr(e.operand);
        if (e.operator === "Не") {
          // В режиме совместимости 1С `Не X` для не-булева — легально.
          if (!this.compat || this.options.strict) this.ensureAssignable(t, T.BOOLEAN, e.operand.span, "операнд 'Не'");
          return T.BOOLEAN;
        }
        this.ensureNumeric(t, e.operand.span, "унарный оператор");
        return T.NUMBER;
      }
      case "BinaryExpression": {
        const lt = this.checkExpr(e.left);
        const rt = this.checkExpr(e.right);
        switch (e.operator) {
          case "И":
          case "Или":
            this.ensureAssignable(lt, T.BOOLEAN, e.left.span, `операнд "${e.operator}"`);
            this.ensureAssignable(rt, T.BOOLEAN, e.right.span, `операнд "${e.operator}"`);
            return T.BOOLEAN;
          case "=":
          case "<>":
          case "<":
          case "<=":
          case ">":
          case ">=":
            return T.BOOLEAN;
          case "+":
            // Сложение строк/чисел. В режиме совместимости 1С складывает
            // разнородные типы сам — не жалуемся на «Строка + Число».
            if (lt.kind === "Primitive" && lt.name === "Строка") return T.STRING;
            if (rt.kind === "Primitive" && rt.name === "Строка") return T.STRING;
            // `Дата + Число` → Дата (1С: прибавление секунд к дате).
            if (isDate(lt) && isNumberish(rt)) return T.DATE;
            if (isDate(rt) && isNumberish(lt)) return T.DATE;
            if (this.compat) {
              if (isNumericish(lt) && isNumericish(rt)) return isDate(lt) || isDate(rt) ? T.DATE : T.NUMBER;
              return T.ANY;
            }
            this.ensureNumeric(lt, e.left.span, "оператор '+'");
            this.ensureNumeric(rt, e.right.span, "оператор '+'");
            return T.NUMBER;
          default:
            // `Дата - Число` → Дата, `Дата - Дата` → Число (разница в секундах).
            if (e.operator === "-" && isDate(lt)) {
              if (isDate(rt)) return T.NUMBER;
              if (isNumberish(rt) || this.compat) return T.DATE;
              this.ensureNumeric(rt, e.right.span, "оператор '-'");
              return T.DATE;
            }
            if (this.compat) {
              // Дата - Число и т.п. в 1С допустимы как операции над числами/датами.
              if (isNumericish(lt) && isNumericish(rt)) return isDate(rt) ? T.DATE : T.NUMBER;
              return T.ANY;
            }
            this.ensureNumeric(lt, e.left.span, `оператор "${e.operator}"`);
            this.ensureNumeric(rt, e.right.span, `оператор "${e.operator}"`);
            return T.NUMBER;
        }
      }
      case "TernaryExpression": {
        const condT = this.checkExpr(e.condition);
        // Условие тернарника должно быть Булево: `?(1, 2, 3)` — ошибка/предупреждение.
        this.ensureAssignable(condT, T.BOOLEAN, e.condition.span, "условие ?()");
        // Ветви тернарника проверяются в суженных окружениях, как в `Если`.
        const t1 = this.withFlow(this.narrowState(e.condition, false), () => this.checkExpr(e.thenExpr));
        const t2 = this.withFlow(this.narrowState(e.condition, true), () => this.checkExpr(e.elseExpr));
        return T.union([t1, t2]);
      }
      case "ArrowFunctionExpression": {
        // Лямбда: отдельная область с параметрами; захват не проверяем здесь —
        // ограничение «без захвата» действует через запрет внешних имён
        // только для объявленных функций; лямбды пока допускаем только в
        // функциональных методах, где вызов разворачивается в цикл.
        const hints = this.lambdaHints.get(e) ?? [];
        this.pushScope();
        try {
          const params = e.params.map((p, i) => {
            // Тип либо объявлен, либо выведен из контекста вызова
            // (элемент массива / аккумулятор для `Свернуть`).
            const pt = p.type ? this.resolveType(p.type) : hints[i] ?? T.ANY;
            this.declare(p.name, pt, true, p.span);
            // Наблюдение на объявлении параметра: hover по `(Акк, Стр)`.
            this.options.onType?.(p.nameSpan ?? p.span, pt);
            return pt;
          });
          const declaredRet = e.returnType ? this.resolveType(e.returnType) : null;
          if (e.block) {
            // Блочная лямбда: `(a, b) => { …; Возврат X; }` — проверяем тело
            // как функцию с возвратом `declaredRet` (или `Любой`), тип
            // возврата — из `Возврат`-ов (как `inferReturnType` у функций).
            const savedRet = this.currentReturnType;
            const savedIsFn = this.currentIsFunction;
            const savedFlow = this.flow;
            this.currentReturnType = declaredRet ?? T.ANY;
            this.currentIsFunction = true;
            this.flow = makeState();
            try {
              // Захват — до проверки тела: иначе локальные переменные тела
              // (`Да = …`) попадут в текущую область и будут приняты за захват.
              this.collectCaptures(e.params, e.block, [], e);
              this.checkBody(e.block);
              const retT = declaredRet ?? this.inferReturnType(e.block);
              return { kind: "Function", params, returnType: retT };
            } finally {
              this.flow = savedFlow;
              this.currentReturnType = savedRet;
              this.currentIsFunction = savedIsFn;
            }
          }
          // Захват внешних переменных однострочной лямбдой — до проверки
          // тела (иначе имена из тела уже в текущей области).
          if (!e.block) this.collectCaptures(e.params, [retStmt(e.body)], [], e);
          const bodyT = this.checkExpr(e.body);
          if (declaredRet) this.ensureAssignable(bodyT, declaredRet, e.body.span, "возвращаемое значение лямбды");
          return { kind: "Function", params, returnType: declaredRet ?? bodyT };
        } finally {
          this.popScope();
        }
      }
      case "StructLiteralExpr": {
        const fields = new Map<string, T.StructField>();
        const seen = new Set<string>();
        for (const f of e.fields) {
          const key = f.name.toLowerCase();
          this.checkStructKey(f.name, f.quoted, f.span);
          if (seen.has(key)) {
            this.diagnostics.warning(f.span, `Повторный ключ структуры "${f.name}"`, "W3043");
          }
          seen.add(key);
          const vt = this.checkExpr(f.value);
          fields.set(key, { name: f.name, key, type: vt, optional: false });
        }
        return { kind: "Struct", fields };
      }
      case "ArrayLiteralExpr": {
        const elemTypes = e.elements.map((el) => this.checkExpr(el));
        return arrayLiteralType(elemTypes);
      }
      case "NullishExpression": {
        // `A ?? B` ≡ `?(A = Неопределено, B, A)`: в «ветке B» A сужено до
        // non-undefined, в «ветке A» — как есть.
        const lt = this.checkExpr(e.left);
        const rightT = this.withFlow(this.narrowStateByUndefined(e.left, true), () =>
          this.checkExpr(e.right),
        );
        const leftT = removeUndefined(lt);
        return T.union([leftT, rightT]);
      }
    }
  }

  /**
   * Instantiate a generic routine at a call site: unify parameter type
   * variables against argument types, then substitute into the return type.
   * Unresolved parameters fall back to `Любой`.
   */
  private checkGenericCall(
    callee: T.FunctionType & { typeParams?: string[] },
    argTypes: T.Type[],
    span: Span,
  ): T.Type {
    const env = new Map<string, T.Type>();
    const params = callee.params ?? [];
    if (argTypes.length !== params.length) {
      this.diagnostics.error(
        span,
        `Ожидалось аргументов: ${params.length}, передано: ${argTypes.length}`,
        "E3050",
      );
    } else {
      for (let i = 0; i < params.length; i++) {
        this.unifyTypeVars(params[i]!, argTypes[i]!, env);
      }
    }
    // Validate each argument against the substituted parameter type.
    for (let i = 0; i < Math.min(params.length, argTypes.length); i++) {
      const substituted = this.substituteTypeVars(params[i]!, env);
      this.ensureAssignable(argTypes[i]!, substituted, span, `аргумент ${i + 1}`);
    }
    return this.substituteTypeVars(callee.returnType, env);
  }

  /** Structural unification: bind type variables found in `pattern`. */
  private unifyTypeVars(pattern: T.Type, actual: T.Type, env: Map<string, T.Type>): void {
    if (pattern.kind === "TypeParam") {
      if (!env.has(pattern.name.toLowerCase())) env.set(pattern.name.toLowerCase(), actual);
      return;
    }
    if (pattern.kind === "Generic" && actual.kind === "Generic" && pattern.name.toLowerCase() === actual.name.toLowerCase()) {
      for (let i = 0; i < Math.min(pattern.args.length, actual.args.length); i++) {
        this.unifyTypeVars(pattern.args[i]!, actual.args[i]!, env);
      }
      return;
    }
    if (pattern.kind === "Collection" && (actual.kind === "Collection" || actual.kind === "Generic")) {
      if (pattern.element) this.unifyTypeVars(pattern.element, this.elementOf(actual), env);
      return;
    }
    if (pattern.kind === "Union") {
      for (const m of pattern.members) this.unifyTypeVars(m, actual, env);
      return;
    }
    if (pattern.kind === "Struct" && actual.kind === "Struct") {
      for (const [k, f] of pattern.fields) {
        const af = actual.fields.get(k);
        if (af) this.unifyTypeVars(f.type, af.type, env);
      }
    }
  }

  /**
   * `Новый Структура("А, Б", 1, "x")` / `Новый Структура("А, Б")`:
   * структура с полями из строкового литерала первого аргумента.
   * Второй формой (массив ключей и значений) не покрываем — тогда `Любой`.
   */
  private structFromArgs(e: A.NewExpression): T.StructType | null {
    const names = e.args[0];
    if (!names || names.kind !== "StringLiteral") return null;
    const list = names.value
      .split(/[,;]/)
      .map((n) => n.trim())
      .filter((n) => n.length > 0);
    if (list.length === 0) return null;
    const fields = new Map<string, T.StructField>();
    const seen = new Set<string>();
    for (const n of list) {
      this.checkStructKey(n, true, e.span);
      const k = n.toLowerCase();
      if (seen.has(k)) this.diagnostics.warning(e.span, `Повторный ключ структуры "${n}"`, "W3043");
      seen.add(k);
      // Тип значения: по позиции (если переданы) — иначе `Любой`.
      const idx = list.indexOf(n) + 1;
      const value = e.args[idx];
      const type = value ? this.inferExprType(value) : T.ANY;
      fields.set(k, { name: n, key: k, type, optional: false });
    }
    return { kind: "Struct", fields };
  }

  /**
   * `С.Вставить("Поле", Значение)` — ещё один способ задать состав структуры
   * (наравне с `Новый Структура("…")`). Если переменная имеет тип `Struct`,
   * поле с выведенным типом добавляется прямо в его `fields` — тогда
   * `ВернутьТипизированнуюСтруктуру()` (и присвоение результата) знает состав.
   * Плюс помечаем имя как «открытое» (для динамических ключей и `Удалить`).
   */
  /**
   * Ключ структуры должен быть допустимым идентификатором встроенного языка
   * (синтакс-помощник: «ключ… должен удовлетворять требованиям, предъявляемым
   * к именованию переменных встроенного языка»): буква/подчёркивание, затем
   * буквы/цифры/подчёркивания, и не ключевое слово языка.
   */
  /** Приёмник — структура: `Struct`-литерал/тип или `Collection «Структура»`. */
  private isStructReceiver(t: T.Type): boolean {
    if (t.kind === "Struct") return true;
    if ((t.kind === "Collection" || t.kind === "Generic") && (t.name ?? "").toLowerCase() === "структура") return true;
    return false;
  }

  private checkStructKey(name: string, _quoted: boolean, span: Span): void {
    if (name.length === 0 || !/^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/.test(name)) {
      this.diagnostics.error(
        span,
        `Ключ структуры "${name}" не является допустимым идентификатором 1С (буква/«_», затем буквы/цифры/«_»)`,
        "E3041",
      );
      return;
    }
    if (KEYWORDS.has(name.toLowerCase())) {
      this.diagnostics.error(span, `Ключ структуры "${name}" совпадает с ключевым словом языка`, "E3042");
    }
  }

  private noteStructInsert(target: A.Expr, args: A.Expr[]): void {
    if (target.kind !== "NameExpression") return;
    const name = args[0];
    if (!name || name.kind !== "StringLiteral") return;
    const key = target.name;
    if (!this.structInsertKeys.has(key)) this.structInsertKeys.set(key, new Set());
    for (const n of name.value.split(",")) {
      const k = n.trim();
      if (k.length > 0) this.checkStructKey(k, true, name.span);
      this.structInsertKeys.get(key)!.add(k.toLowerCase());
    }
    // Тип значения: второй аргумент (для `Вставить("А, Б", 1, 2)` — по позиции).
    const names = name.value
      .split(",")
      .map((n) => n.trim())
      .filter((n) => n.length > 0);
    const binding = this.lookup(target.name);
    const flowType = this.flow.vars.get(key.toLowerCase())?.type;
    const recvT = binding?.type ?? flowType;
    if (!recvT || recvT.kind !== "Struct" || recvT.meta !== undefined) return;
    for (let i = 0; i < names.length; i++) {
      const fieldName = names[i]!;
      const fk = fieldName.toLowerCase();
      if (recvT.fields.has(fk)) continue;
      const valueArg = args[i + 1];
      const valueType = valueArg ? this.inferExprType(valueArg) : T.ANY;
      recvT.fields.set(fk, { name: fieldName, key: fk, type: valueType, optional: false });
    }
  }

  /**
   * `Таблица.Колонки.Добавить("Имя")` — колонка появляется в схеме таблицы.
   * Тип колонки известен только если второй аргумент — аннотация-описание
   * (`Новый ОписаниеТипов("Число")` не разбираем) — остаётся `Любой`.
   */
  private noteTableColumn(table: T.CollectionType, args: A.Expr[]): void {
    const nameArg = args[0];
    if (!nameArg || nameArg.kind !== "StringLiteral") return;
    const name = nameArg.value.trim();
    if (name.length === 0) return;
    if (!table.columns) table.columns = { kind: "Struct", fields: new Map() };
    const key = name.toLowerCase();
    if (table.columns.fields.has(key)) return;
    table.columns.fields.set(key, { name, key, type: T.ANY, optional: false });
  }

  /** Методы `Структуры`, которых нет в минимальной модели. */
  private isStructPlatformMethod(prop: string): boolean {
    return ["вставить", "удалить", "свойство", "очистить", "скопировать", "вставить"].includes(prop);
  }

  /** Переменные, в которые делали `.Вставить("Поле", …)`. */
  private readonly structInsertKeys = new Map<string, Set<string>>();

  private elementOf(t: T.Type): T.Type {
    if (t.kind === "Generic") return t.args[0] ?? T.ANY;
    if (t.kind === "Collection") {
      if (t.columns) return { kind: "Collection", name: "СтрокаТаблицыЗначений", columns: t.columns };
      return t.element ?? T.ANY;
    }
    return T.ANY;
  }

  /** Replace type variables with their inferred binds (or `Любой`). */
  private substituteTypeVars(t: T.Type, env: Map<string, T.Type>): T.Type {
    switch (t.kind) {
      case "TypeParam":
        return env.get(t.name.toLowerCase()) ?? T.ANY;
      case "Generic":
        return { kind: "Generic", name: t.name, args: t.args.map((a) => this.substituteTypeVars(a, env)) };
      case "Collection":
        return t.element ? { kind: "Collection", name: t.name, element: this.substituteTypeVars(t.element, env) } : t;
      case "Union":
        return T.union(t.members.map((m) => this.substituteTypeVars(m, env)));
      case "Struct": {
        const fields = new Map<string, T.StructField>();
        for (const [k, f] of t.fields) fields.set(k, { ...f, type: this.substituteTypeVars(f.type, env) });
        return { kind: "Struct", fields };
      }
      case "Function":
        return {
          kind: "Function",
          params: t.params ? t.params.map((p) => this.substituteTypeVars(p, env)) : null,
          returnType: this.substituteTypeVars(t.returnType, env),
        };
      default:
        return t;
    }
  }

  /**
   * `Массив.Отобразить(Ф)` требует функцию ровно с одним параметром; тип
   * параметра и результата выводится из сигнатуры (T) => U.
   */
  /**
   * Для `Коллекция.Свернуть((Акк, Стр) => …)` и `Отобразить/Отфильтровать`
   * запоминает контекстные типы параметров лямбды (элемент и аккумулятор),
   * чтобы их можно было не аннотировать.
   */
  private hintLambdaArgs(call: A.CallExpression, calleeT: T.Type): void {
    void calleeT;
    if (call.callee.kind !== "PropertyAccessExpression") return;
    const raw = call.callee.property.toLowerCase();
    const method =
      raw === "map" ? "отобразить" : raw === "filter" ? "отфильтровать" : raw === "reduce" ? "свернуть" : raw === "sort" ? "сортировать" : raw;
    if (method !== "отобразить" && method !== "отфильтровать" && method !== "свернуть" && method !== "сортировать") return;
    const lam = call.args[0];
    if (!lam || lam.kind !== "ArrowFunctionExpression") return;
    const elem = this.elementOfType(this.inferExprType(call.callee.object));
    if (method === "свернуть") {
      const acc = call.args[1] ? this.inferExprType(call.args[1]) : T.ANY;
      this.lambdaHints.set(lam, [acc, elem]);
    } else if (method === "сортировать") {
      this.lambdaHints.set(lam, [elem, elem]);
    } else {
      this.lambdaHints.set(lam, [elem]);
    }
  }

  /**
   * `СправочникСсылка.X.ПолучитьОбъект()` / `ДокументСсылка.X.ПолучитьОбъект()`
   * → объект того же X из деклараций (`#1c СправочникОбъект.X = XСсылка`):
   * реквизиты и стандартные методы вида (`Записать`, `Прочитать`, …).
   * `null` — это не `ПолучитьОбъект` или объект не из метаданных.
   */
  private getObjectReturnOf(method: string, recvT: T.Type): T.Type | null {
    if (method.toLowerCase() !== "получитьобъект") return null;
    if (recvT.kind !== "Struct" || recvT.meta === undefined || !recvT.meta.includes(".")) return null;
    const [kind, objectName] = recvT.meta.split(".", 2) as [string, string];
    const objKind = kind.startsWith("справочник")
      ? "СправочникОбъект"
      : kind.startsWith("документ")
        ? "ДокументОбъект"
        : kind.startsWith("планобмена")
          ? "ПланОбменаОбъект"
          : null;
    if (!objKind) return null;
    return this.metaBindingOfPartsReady([objKind, objectName]);
  }

  /**
   * Неизвестный член (`Метод`/`Свойство`) у известного типа.
   * `Любой`/`Неизвестный` — предупреждение (динамика), остальные — ошибка.
   */
  private reportUnknownMember(
    recv: T.Type,
    member: string,
    span: Span,
    isCall: boolean,
  ): void {
    const what = isCall ? "метода" : "свойства";
    if (recv.kind === "Any" || recv.kind === "Unknown") {
      this.diagnostics.warning(span, `Тип "Любой": ${what} "${member}" не проверен`, "W3080");
      return;
    }
    // Объединение с `Любой`/`Неопределено` — динамика, а не ошибка:
    // `Если Х = Неопределено Тогда …` сужает, но не везде.
    if (recv.kind === "Union") {
      const dynamicish = recv.members.some(
        (m) => m.kind === "Any" || m.kind === "Unknown" || m.kind === "Undefined",
      );
      const known = recv.members.filter((m) => m.kind !== "Any" && m.kind !== "Unknown" && m.kind !== "Undefined");
      if (dynamicish) {
        // Проверяем, что член есть хотя бы у одного известного члена.
        const anyKnown = known.some((m) => this.propertyTypeFor(m, member) !== null || methodsFor(m).has(member.toLowerCase()));
        if (!anyKnown) {
          this.diagnostics.warning(
            span,
            `Тип ${T.typeToString(recv)}: ${what} "${member}" не проверен (есть «Любой»/`+
              `«Неопределено»)`,
            "W3080",
          );
          return;
        }
        // Член есть у известного члена, но в объединении есть `Неопределено`
        // (например, `Соответствие.Получить(Ключ)` без проверки / опциональное
        // поле) — в рантайме `Неопределено.Метод()` — ошибка: предупреждаем
        // мягко (в strict — как обычно). Guard-сужение (`Если … = Неопределено
        // Тогда … Вставить … КонецЕсли`) уже убрало `Неопределено` из типа.
        if (recv.members.some((m) => m.kind === "Undefined")) {
          this.diagnostics.warning(
            span,
            `Тип ${T.typeToString(recv)}: может быть «Неопределено», ${what} "${member}" не проверен`,
            "W3080",
          );
        }
        return;
      }
      if (recv.members.every((m) => m.kind === "Never")) return;
    }
    if (recv.kind === "Collection" && recv.name.toLowerCase() === "строкатаблицызначений" && recv.columns) {
      // Колонки `ТаблицаЗначений` known из `Колонки.Добавить("…")` (или
      // выгрузки запроса): как у структуры с известным составом.
      this.diagnostics.error(
        span,
        `СтрокаТаблицыЗначений не содержит ${what} "${member}" (колонки: ${[...recv.columns.fields.values()].map((f) => f.name).join(", ") || "нет"})`,
        isCall ? "E3031" : "E3032",
      );
      return;
    }
    if (recv.kind === "Struct") {
      // Тип из деклараций, которого нет среди резолвящихся псевдонимов
      // (менеджер объекта ссылается на сам объект) — состав неизвестен.
      if (recv.meta !== undefined && recv.fields.size === 0) return;
      // Структура с ИЗВЕСТНЫМ составом (`Новый Структура("А", …)` или
      // `.Вставить("А", …)`) — как именованный тип: опечатка в поле — ошибка
      // (и в compat: состав выведен из литералов, а не «рантайм»).
      // «Открытая» структура (`Новый Структура` без полей и без `.Вставить`,
      // или `.Вставить` с нелитеральным именем/`.Удалить`) — предупреждение.
      const dynamicInsert = this.structInsertKeys.size > 0 && recv.fields.size === 0;
      if (recv.meta === undefined && recv.fields.size > 0) {
        this.diagnostics.error(
          span,
          `Структура не содержит поля/метода "${member}"`,
          isCall ? "E3031" : "E3032",
        );
        return;
      }
      if (recv.meta === undefined && (this.compat || dynamicInsert)) {
        this.diagnostics.warning(span, `Структура: ${what} "${member}" задано в рантайме`, "W3081");
        return;
      }
      this.diagnostics.error(
        span,
        `Структура не содержит поля/метода "${member}"`,
        isCall ? "E3031" : "E3032",
      );
      return;
    }
    // У `Неопределено` доступы допустимы в защитном стиле.
    if (recv.kind === "Undefined") return;
    // `Никогда` — недостижимая ветка (сужение дало пустое множество):
    // это не «неизвестный член», а мёртвый код.
    if (recv.kind === "Never") {
      this.diagnostics.warning(span, `Недостижимый код: ${what} "${member}"`, "W3082");
      return;
    }
    // «Открытые» объекты (выборка запроса) содержат незнакомые поля (колонки):
    // это не ошибка, но и не тишина — предупреждаем, что член не проверен.
    if ((recv.kind === "Collection" || recv.kind === "Generic") && isOpenObject(recv.name)) {
      this.diagnostics.warning(
        span,
        `Тип ${T.typeToString(recv)} «открыт»: ${what} "${member}" не проверен`,
        "W3081",
      );
      return;
    }
    if (this.compat && !this.options.strict) {
      // Валидный 1С-код не должен давать ошибок: неизвестный член у известного
      // типа — предупреждение (модель платформы неполна, структура динамична).
      this.diagnostics.warning(span, `Тип ${T.typeToString(recv)}: ${what} "${member}" не проверен`, "W3033");
      return;
    }
    this.diagnostics.error(
      span,
      `Тип ${T.typeToString(recv)} не содержит ${what} "${member}"`,
      "E3033",
    );
  }

  /**
   * Если выражение — путь, совпадающий с привязанным платформенным именем
   * (`Перечисления.ВариантыОбеспечения`), возвращает объявленный тип.
   */
  private platformTypeForPath(e: A.Expr): T.Type | null {
    const parts: string[] = [];
    let cur: A.Expr = e;
    for (;;) {
      if (cur.kind === "PropertyAccessExpression") {
        parts.unshift(cur.property);
        cur = cur.object;
        continue;
      }
      if (cur.kind === "NameExpression") {
        parts.unshift(cur.name);
        break;
      }
      return null;
    }
    const aliasName = this.platformTypeMap.get(parts.join(".").toLowerCase());
    if (!aliasName) return null;
    const target = this.typeAliases.get(aliasName.toLowerCase());
    if (!target) return null;
    return this.resolveAliasCached(aliasName, target.decl.type);
  }

  /** Является ли выражение вызываемым (`e(...)`)? */
  private isCalleeOfCall(e: A.Expr): boolean {
    return this.calleeStack.length > 0 && this.calleeStack[this.calleeStack.length - 1] === e;
  }

  private readonly calleeStack: A.Expr[] = [];

  /**
   * Имя на верхнем уровне модуля (имя коллекции метаданных, а не локальная
   * переменная): локальная переменная с тем же именем перекрывает
   * `Справочники` по обычной 1С-семантике.
   */
  private isTopLevelName(e: A.NameExpression): boolean {
    return this.lookup(e.name) === undefined && !this.routines.has(e.name.toLowerCase());
  }

  /**
   * Вызов `Имя(...)` имени, которого нет ни среди переменных, ни среди
   * глобальных функций платформы (`GLOBALS`), ни среди процедур/функций
   * модуля, ни среди типов/менеджеров/коллекций метаданных.
   */
  private unknownRoutineCall(callee: A.NameExpression): boolean {
    return this.isUnknownName(callee);
  }

  /**
   * Имя не найдено нигде: нет в областях видимости (переменные/параметры),
   * в `GLOBALS`, в процедурах/функциях модуля, в типах/менеджерах/коллекциях
   * метаданных. Общая база для W3100/E3012 (вызов) и W3101/E3013 (значение).
   */
  private isUnknownName(e: A.NameExpression): boolean {
    const key = e.name.toLowerCase();
    if (this.lookup(e.name) !== undefined) return false;
    if (this.routineNames.has(key)) return false;
    if (GLOBALS.has(key)) return false;
    if (this.routines.has(key)) return false;
    // Имя типа или менеджер: `Новый Структура`, `Справочники` — не вызов.
    if (this.typeNameFallback(e.name) !== null) return false;
    if (this.managerTypeOfCollection(e.name) !== null) return false;
    if (this.isMetaCollection(e.name)) return false;
    if (builtinEnumType(e.name) !== null) return false;
    return true;
  }

  /** `Справочники`/`Документы`/… → тип коллекции менеджеров из деклараций. */
  private managerTypeOfCollection(name: string): T.Type | null {
    const collection = name.toLowerCase();
    const managerAliases: string[] = [];
    for (const [platform, alias] of this.platformTypeMap) {
      const parts = platform.split(".");
      // `#1c Справочники.Склады = Склады` — менеджер коллекции.
      if (parts.length === 2 && parts[0] === collection) managerAliases.push(alias);
    }
    if (managerAliases.length === 0) return null;
    // Псевдоним менеджера (`XМенеджер = X.Менеджер`) резолвить нельзя:
    // `X` в декларациях не объявлен, и заглушка псевдонима затрёт сам
    // менеджер. Состав собираем из ссылки (`#1c СправочникСсылка.X`) —
    // реквизиты, по которым идёт отбор в `НайтиПоНаименованию`/`НайтиПоКоду`.
    // `Справочники` — коллекция: члены — сами менеджеры по именам объектов
    // (`Справочники.Склады` → состав менеджера). Один менеджер сюда не
    // подставляем: иначе `Справочники.X` получил бы реквизиты первого объекта.
    // Член коллекции — полный состав менеджера (реквизиты + стандартные
    // методы), а не голый псевдоним `XМенеджер`: иначе `Справочники.X`
    // через `checkExpr` приходит без методов и вызов падает в `Любой`.
    const members = managerAliases.map((alias) => {
      const manager = this.managerStructOf(alias);
      return { name: alias, type: (manager as T.Type | null) ?? T.ANY };
    });
    return {
      kind: "Struct",
      fields: new Map(members.map((m) => [m.name.toLowerCase(), { name: m.name, key: m.name.toLowerCase(), type: m.type, optional: false }])),
    };
  }

  /**
   * Член менеджера по привязкам деклараций: `Справочники.X.<член>` —
   * реквизит ссылки (`#1c СправочникСсылка.X`) или сам менеджер
   * (`#1c Справочники.X`, когда `X` однобуквенный псевдоним).
   */
  private managerMemberBinding(object: A.Expr, property: string): T.Type | null {
    if (object.kind !== "PropertyAccessExpression") return null;
    const root = object.object;
    if (root.kind !== "NameExpression" || !this.isMetaCollection(root.name)) return null;
    const key = `${root.name.toLowerCase()}.${object.property.toLowerCase()}.${property.toLowerCase()}`;
    const direct = this.platformTypeMap.get(key);
    if (direct) {
      const t = this.typeAliases.get(direct.toLowerCase());
      return t ? this.asMeta(this.resolveAliasCached(direct, t.decl.type), key) : T.ANY;
    }
    const sameName = this.platformTypeMap.get(`${root.name.toLowerCase()}.${property.toLowerCase()}`);
    if (sameName) {
      const t = this.typeAliases.get(sameName.toLowerCase());
      return t ? this.asMeta(this.resolveAliasCached(sameName, t.decl.type), sameName) : T.ANY;
    }
    return null;
  }

  /**
   * `Справочники.X` (узлом) — состав менеджера из деклараций:
   * реквизиты ссылки и стандартные методы (`НайтиПоНаименованию` → ссылка).
   */
  private managerTypeFromCollection(object: A.Expr): T.Type | null {
    if (object.kind !== "PropertyAccessExpression") return null;
    const root = object.object;
    if (root.kind !== "NameExpression" || !this.isMetaCollection(root.name)) return null;
    const alias = this.platformTypeMap.get(`${root.name.toLowerCase()}.${object.property.toLowerCase()}`);
    return alias ? this.managerStructOf(alias) : null;
  }

  /**
   * Состав менеджера `X` по привязкам деклараций: реквизиты ссылки
   * (`#1c СправочникСсылка.X = XСсылка`) + стандартные методы менеджера.
   */
  private managerStructOf(managerAlias: string): T.StructType | null {
    const base = managerAlias.toLowerCase();
    if (!base.endsWith("менеджер")) return null;
    const name = base.slice(0, -"менеджер".length);
    // Ключ платформенного имени (`документссылка.x`) и его псевдоним.
    const refKey = [`справочникссылка.${name}`, `документссылка.${name}`, `планобменассылка.${name}`].find((k) =>
      this.platformTypeMap.has(k),
    );
    const ref = refKey ? this.platformTypeMap.get(refKey) : undefined;
    const refAlias = ref ? this.typeAliases.get(ref.toLowerCase()) : undefined;
    const refType = refAlias
      ? this.aliasPlaceholders.get(ref!.toLowerCase()) ?? this.resolveAliasCached(ref!, refAlias.decl.type)
      : undefined;
    const fields = new Map<string, T.StructField>();
    if (refType && refType.kind === "Struct") {
      for (const [k, f] of refType.fields) fields.set(k, f);
    }
    // Стандартные методы возвращают ту же ссылку. Ссылку берём и при пустой
    // заглушке: во время ленивого вывода (`inferReturnType`) `platformTypeMap`
    // восстанавливается снапшотом, реквизиты ещё не подгружены — но тип
    // «СправочникСсылка.X» от этого не перестаёт быть известным.
    const self: T.Type =
      refKey !== undefined
        ? {
            ...(refType?.kind === "Struct" ? refType : { kind: "Struct" as const, fields: new Map() }),
            meta: refKey,
            metaObject: ref && /ссылка$/i.test(ref) ? undefined : name,
          }
        : T.ANY;
    // Объект (`СоздатьЭлемент`/`СоздатьДокумент`) — `ДокументОбъект.X` /
    // `СправочникОбъект.X` / `ПланВидовХарактеристикОбъект.X` по `#1c`-привязке
    // деклараций (реквизиты те же, что у ссылки), иначе — `self`.
    // Имя объекта в исходном написании — из псевдонима (`XСсылка` → `X`).
    const displayName =
      ref && /ссылка$/i.test(ref) ? ref.slice(0, -"Ссылка".length) : name;
    const objMeta = refKey !== undefined ? refKey.replace(/ссылка\./, "объект.") : undefined;
    const objType: T.Type =
      objMeta !== undefined
        ? (() => {
            const parts = objMeta.split(".", 2) as [string, string];
            const bound = this.metaBindingOfPartsReady(parts) ?? this.metaBindingOfParts(parts);
            if (bound && bound.kind === "Struct") return { ...bound, metaObject: bound.metaObject ?? displayName };
            return {
              ...(refType?.kind === "Struct" ? refType : { kind: "Struct" as const, fields: new Map() }),
              meta: objMeta,
              metaObject: displayName,
            } as T.Type;
          })()
        : self;
    for (const [method, sig] of STANDARD_MANAGER_METHODS) {
      const fn: T.FunctionType = {
        kind: "Function",
        params: sig.params,
        returnType: sig.returnType === "self" ? self : sig.returnType === "object" ? objType : sig.returnType,
      };
      const display = method.charAt(0).toUpperCase() + method.slice(1);
      fields.set(method, { name: display, key: method, type: fn, optional: false });
    }
    // Методы модуля менеджера из деклараций (`Функция X_Метод(…)`). Возврат
    // у большинства не указан (в конфигурации он выводится из тела модуля),
    // поэтому такие методы `Любой` — но вызов уже типизирован составом.
    for (const [key, routine] of this.routines) {
      if (!key.startsWith(`${name}_`)) continue;
      if (routine.decl === undefined || routine.decl.kind !== "FunctionDecl") continue;
      const method = key.slice(name.length + 1);
      if (method === "") continue;
      const fn: T.FunctionType = {
        kind: "Function",
        params: routine.params ?? [],
        returnType: this.ensureReturn(routine) ?? T.ANY,
      };
      fields.set(method, { name: method, key: method, type: fn, optional: false });
    }
    return fields.size > 0 ? { kind: "Struct", fields } : null;
  }

  /** Имя псевдонима/привязки, использованное как тип (`Новый X`). */
  private typeNameFallback(name: string): T.Type | null {
    const alias = this.typeAliases.get(name.toLowerCase());
    if (alias && alias.params.length === 0) {
      const resolved = this.resolveAliasCached(alias.decl.name, alias.decl.type);
      if (resolved.kind !== "Any") return resolved;
    }
    const builtinEnum = builtinEnumValueType(name);
    if (builtinEnum) return builtinEnum;
    const viaMeta = this.metaBindingOfParts([name]);
    return viaMeta;
  }

  /** `Справочники`/`Документы` — имя встроенной коллекции метаданных. */
  private isMetaCollection(name: string): boolean {
    return ["справочники", "документы", "перечисления", "регистрынакопления", "регистрысведений"].includes(
      name.toLowerCase(),
    );
  }

  /** Тип `Документы.X` / `Справочники.X` по привязке из деклараций. */
  private metaBindingType(e: A.PropertyAccessExpression): T.Type | null {
    // `Справочники.X` (менеджер) — из привязки деклараций.
    // `Перечисления.X.Значение` — полный путь из деклараций.
    return this.metaBindingOfPath(e);
  }

  /**
   * Тип по привязке `#1c <путь>`: менеджер (`Справочники.X`),
   * перечисление (`Перечисления.X`), табличная часть (`Справочник.X.ТЧ`).
   */
  private metaBindingOfPath(e: A.Expr): T.Type | null {
    const key = this.metaPathKey(e);
    if (!key) return null;
    const alias = this.platformTypeMap.get(key);
    if (!alias) return null;
    const target = this.typeAliases.get(alias.toLowerCase());
    const type = target ? this.resolveAliasCached(alias, target.decl.type) : T.ANY;
    return this.asMeta(type, key);
  }

  /** Тип по `#1c <путь>` для многочастного имени типа (`СправочникСсылка.X`). */
  /**
   * Тип ссылочной колонки запроса (`Справочник.Номенклатура`,
   * `Документ.ЗаказКлиента`, `Перечисления.СтатусыЗаказов`) по `#1c`-привязкам
   * деклараций. Не нашли привязки — `Любой`.
   */
  private queryRefType(ref: string): T.Type {
    const lower = ref.toLowerCase();
    let key: string | null = null;
    if (lower.startsWith("справочник.")) key = "справочникссылка." + lower.slice("справочник.".length);
    else if (lower.startsWith("документ.")) key = "документссылка." + lower.slice("документ.".length);
    else if (lower.startsWith("планобмена.")) key = "планобменассылка." + lower.slice("планобмена.".length);
    else if (lower.startsWith("планвидовхарактеристик.")) key = "планвидовхарактеристикссылка." + lower.slice("планвидовхарактеристик.".length);
    else if (lower.startsWith("перечисления.")) key = lower;
    if (!key || (!this.platformTypeMap.has(key) && !this.typeAliases.has(key))) {
      // `Перечисления.X` может быть без привязки — попробуем alias самого имени.
      if (this.typeAliases.has(lower)) return this.resolveAliasCached(lower, this.typeAliases.get(lower)!.decl.type);
      // Деклараций нет (лёгкий проход / чекер без `--decls`): всё равно
      // знаем вид и имя ссылки (`Справочник.Номенклатура` → `СправочникСсылка.Номенклатура`)
      // — тип-мета с пустыми полями: hover покажет имя, реквизиты не проверяются.
      if (key) return this.refMetaFallback(key);
      return T.ANY;
    }
    const aliasName = this.platformTypeMap.get(key) ?? key;
    const viaMeta = this.metaBindingOfParts(key.split("."));
    if (viaMeta) return viaMeta;
    const target = this.typeAliases.get(aliasName.toLowerCase());
    if (target) return this.resolveAliasCached(aliasName, target.decl.type);
    return this.refMetaFallback(key);
  }

  /** `справочникссылка.номенклатура` → `Struct{meta}` (без деклараций, пустые поля). */
  private refMetaFallback(key: string, displayObject?: string): T.Type {
    const [kind, ...rest] = key.split(".");
    const prefix: Record<string, string> = {
      справочникссылка: "СправочникСсылка",
      документссылка: "ДокументСсылка",
      планобменассылка: "ПланОбменаСсылка",
      планвидовхарактеристикссылка: "ПланВидовХарактеристикСсылка",
      перечисления: "Перечисления",
    };
    const disp = prefix[kind ?? ""];
    if (!disp || rest.length === 0) return T.ANY;
    const objectName = displayObject ?? rest.join(".");
    const meta = `${disp.toLowerCase()}.${objectName.toLowerCase()}`;
    return { kind: "Struct", fields: new Map(), meta, metaObject: objectName };
  }

  /** `queryColumnsToStruct` с резолвом ссылочных колонок по декларациям. */
  private queryColumnsToStructTyped(columns: ResultColumn[]): T.StructType | null {
    return queryColumnsToStruct(columns, (ref) => this.queryRefType(ref));
  }

  private metaBindingOfParts(parts: string[]): T.Type | null {
    const key = parts.join(".").toLowerCase();
    const alias = this.platformTypeMap.get(key);
    if (!alias) return null;
    const target = this.typeAliases.get(alias.toLowerCase());
    const type = target ? this.resolveAliasCached(alias, target.decl.type) : T.ANY;
    // Исходное написание объекта (`Номенклатура`), если парт было ≥ 2:
    // `СправочникСсылка.Номенклатура` → metaObject = «Номенклатура», чтобы
    // `typeToString` печатал имя в регистре из кода, а не в нижнем.
    const objectName = parts.length >= 2 ? parts.slice(1).join(".") : undefined;
    return this.asMeta(type, key, objectName);
  }

  /**
   * Тип метаданных `ключ` (`справочникобъект.номенклатура`), дождавшись
   * полного псевдонима: во время вычисления (заглушка с пустыми полями)
   * `metaBindingOfParts` может отдать пустую структуру — тогда возвращаем
   * `null`, чтобы вызывающий откатился на `meta`-тип (его поля подтянутся
   * позже, когда псевдоним досчитается).
   */
  private metaBindingOfPartsReady(parts: string[]): T.Type | null {
    const key = parts.join(".").toLowerCase();
    const alias = this.platformTypeMap.get(key);
    if (!alias) return null;
    const cached = this.resolvedAliasCache.get(alias.toLowerCase());
    if (!cached) {
      const target = this.typeAliases.get(alias.toLowerCase());
      if (!target) return null;
      const hole = this.aliasPlaceholders.get(alias.toLowerCase());
      if (hole && hole.alias === alias.toLowerCase()) return null;
      const resolved = this.resolveAliasCached(alias, target.decl.type);
      return this.asMeta(resolved, key);
    }
    if (cached.kind === "Struct" && cached.alias === alias.toLowerCase() && cached.fields.size === 0) return null;
    return this.asMeta(cached, key);
  }

  /** Пометить тип как «из метаданных» (статичный состав реквизитов). */
  private asMeta(type: T.Type, name: string, displayObject?: string): T.Type {
    if (type.kind !== "Struct") return type;
    const withTab = this.withTabularSections(type, name);
    if (displayObject && !withTab.metaObject) return { ...withTab, meta: name, metaObject: displayObject };
    return { ...withTab, meta: name };
  }

  /**
   * Добавить табличные части объекта метаданных к его ссылке/объекту.
   * В декларациях ТЧ заданы отдельно: `#1c Документ.X.ТЧ = XТабличнаяЧасть_ТЧ`,
   * `#1c Справочник.X.ТЧ = …`; в 1С они поля объекта/ссылки
   * (`ВозвратТоваров.Товары` — `ТаблицаЗначений` с колонками ТЧ).
   */
  private withTabularSections(type: T.StructType, metaKey: string): T.StructType {
    const dot = metaKey.indexOf(".");
    if (dot < 0) return type;
    const kind = metaKey.slice(0, dot).toLowerCase();
    // Табличные части есть только у объекта (`ДокументОбъект.X`,
    // `СправочникОбъект.X`, …), у ссылки (`ДокументСсылка.X`) их нет.
    const collection =
      kind === "документобъект" || kind === "документы"
        ? "документ"
        : kind === "справочникобъект" || kind === "справочники"
          ? "справочник"
          : kind === "планобменаобъект" || kind === "планыобмена"
            ? "планобмена"
            : kind === "планвидовхарактеристикобъект"
              ? "планвидовхарактеристик"
              : null;
    if (!collection) return type;
    const objectName = metaKey.slice(dot + 1).toLowerCase();
    if (objectName.includes(".")) return type;
    const prefix = `${collection}.${objectName}.`;
    let fields: Map<string, T.StructField> | null = null;
    for (const [key, alias] of this.platformTypeMap) {
      if (!key.startsWith(prefix)) continue;
      const tsKey = key.slice(prefix.length);
      if (tsKey.includes(".")) continue;
      if (fields === null) fields = new Map(type.fields);
      if (fields.has(tsKey)) continue;
      // Колонки ТЧ: структура из `XТабличнаяЧасть_ТЧ`.
      const target = this.typeAliases.get(alias.toLowerCase());
      const tsType = target ? this.resolveAliasCached(alias, target.decl.type) : null;
      const columns: T.StructType =
        tsType && tsType.kind === "Struct" ? tsType : { kind: "Struct", fields: new Map() };
      const tsField: T.Type = { kind: "Collection", name: "ТаблицаЗначений", columns };
      // Исходное написание имени ТЧ — из псевдонима (`XТабличнаяЧасть_Товары` → `Товары`).
      const marker = alias.lastIndexOf("ТабличнаяЧасть_");
      const displayName = marker >= 0 ? alias.slice(marker + "ТабличнаяЧасть_".length) : tsKey;
      fields.set(tsKey, { name: displayName, key: tsKey, type: tsField, optional: false });
    }
    return fields ? { ...type, fields } : type;
  }

  /** Полный путь выражения (`Перечисления.Х.Значение`) в нижнем регистре. */
  private metaPathKey(e: A.Expr): string | null {
    const parts: string[] = [];
    let cur: A.Expr = e;
    for (;;) {
      if (cur.kind === "PropertyAccessExpression") {
        parts.unshift(cur.property.toLowerCase());
        cur = cur.object;
        continue;
      }
      if (cur.kind === "NameExpression") {
        parts.unshift(cur.name.toLowerCase());
        return parts.join(".");
      }
      return null;
    }
  }

  /** `Справочники.X` → тип менеджера X (по привязке деклараций). */
  private managerOfCollectionObject(object: A.Expr): T.Type | null {
    if (object.kind !== "PropertyAccessExpression") return null;
    const root = object.object;
    if (root.kind !== "NameExpression" || !this.isMetaCollection(root.name) || !this.isTopLevelName(root)) return null;
    const key = `${root.name.toLowerCase()}.${object.property.toLowerCase()}`;
    const alias = this.platformTypeMap.get(key);
    if (!alias) return null;
    // Состав менеджера (реквизиты + стандартные методы `…→ссылка`), а не
    // пустой псевдоним `XМенеджер = X.Менеджер`.
    return this.managerStructOf(alias);
  }

  /** Поле структуры по имени (без учёта регистра), опциональные — `| Неопределено`. */
  private structField(type: T.Type, name: string): T.Type | null {
    if (type.kind !== "Struct") return null;
    const field = type.fields.get(name.toLowerCase());
    if (!field) return null;
    return field.optional ? T.union([field.type, T.UNDEFINED]) : field.type;
  }

  /** Ключ привязки `#1c Справочники.X` (<коллекция>.<имя>) по полному пути. */
  private metaBindingKey(e: A.Expr): string | null {
    if (e.kind !== "PropertyAccessExpression") return null;
    const root = e.object;
    if (root.kind !== "NameExpression" || !this.isMetaCollection(root.name)) return null;
    if (!this.isTopLevelName(root)) return null;
    return `${root.name.toLowerCase()}.${e.property.toLowerCase()}`;
  }

  private checkMapFunctionArg(argTypes: T.Type[], span: Span): void {
    const fn = argTypes[0];
    if (!fn) return;
    if (fn.kind === "Any" || fn.kind === "Unknown") return;
    if (fn.kind !== "Function") {
      this.diagnostics.error(span, "Отобразить ожидает функцию, а не значение", "E3060");
      return;
    }
    if (fn.params && fn.params.length !== 1) {
      this.diagnostics.error(
        span,
        `Функция для "Отобразить" должна принимать один параметр, передано ${fn.params.length}`,
        "E3061",
      );
    }
  }

  /**
   * Проверка вызова по сигнатуре метода (`MethodSig`): `variadic` допускает
   * произвольное число аргументов и «лишние»/неполные типы (сигнатуры
   * платформы, полученные из синтакс-помощника); типы переданных аргументов
   * всё равно сверяются с соответствующими параметрами.
   */
  private checkCallArgsSig(sig: MethodSig, argTypes: T.Type[], span: Span): void {
    if (sig.variadic) {
      const params = sig.params ?? [];
      for (let i = 0; i < Math.min(params.length, argTypes.length); i++) {
        const src = argTypes[i]!;
        const dst = params[i]!;
        if (dst.kind === "Any") continue;
        if (src.kind === "Any") continue; // не ругаемся на «Любой» в вариадических методах
        this.ensureAssignable(src, dst, span, `аргумент ${i + 1}`);
      }
      return;
    }
    if (sig.params) this.checkCallArgs(sig.params, argTypes, span);
  }

  private checkCallArgs(params: T.Type[], argTypes: T.Type[], span: Span): void {
    if (argTypes.length !== params.length) {
      // Сигнатуры платформы в MVP неполны (необязательные параметры,
      // перегрузки). Несовпадение арности — предупреждение, а не ошибка:
      // ложные ошибки на валидном 1С недопустимы.
      this.diagnostics.warning(
        span,
        `Арность вызова: ожидалось ${params.length}, передано ${argTypes.length} (сигнатура может быть неполной)`,
        "W3050",
      );
      return;
    }
    for (let i = 0; i < params.length; i++) {
      const src = argTypes[i]!;
      const dst = params[i]!;
      if (src.kind === "Any" && dst.kind !== "Any") {
        this.diagnostics.warning(
          span,
          `Аргумент ${i + 1} имеет невыведенный тип (Любой), а параметр ожидает ${T.typeToString(dst)}`,
          "W3091",
        );
        continue;
      }
      this.ensureAssignable(src, dst, span, `аргумент ${i + 1}`);
    }
  }



  private elementType(t: T.Type): T.Type {
    if (t.kind === "Generic") return t.args[0] ?? T.ANY;
    if (t.kind === "QueryResult") {
      // `ТаблицаЗначений<{…}>` / `Выборка<{…}>` из запроса: элемент цикла —
      // строка таблицы / строка выборки с теми же колонками.
      const name = t.name.toLowerCase() === "выборкаизрезультатазапроса" ? "ВыборкаИзРезультатаЗапроса" : t.name;
      return { kind: "QueryResult", name, columns: t.columns };
    }
    if (t.kind === "Collection") {
      // Строка `ТаблицаЗначений` с известными колонками (как `Т.Добавить()`).
      if (t.columns) return { kind: "Collection", name: "СтрокаТаблицыЗначений", columns: t.columns };
      return t.element ?? T.ANY;
    }
    return T.ANY;
  }

  // ===== narrowing =====

  private narrowEnvironment(cond: A.Expr): Map<string, T.Type> {
    const env = new Map<string, T.Type>();
    this.narrowInto(cond, env);
    return env;
  }

  private narrowInto(
    cond: A.Expr,
    env: Map<string, T.Type>,
    negate = false,
    narrowed?: Map<string, T.Type>,
    envPaths?: Map<string, T.Type>,
  ): void {
    const paths = envPaths ?? new Map<string, T.Type>();
    // Тип имени в условии. Только прямое имя (`x = Неопределено`); доступ к
    // полю условия не сужаем (это отдельная задача — discriminant по полям).
    const baseType = (name: string): T.Type | undefined => {
      const narrowedType = narrowed?.get(name.toLowerCase());
      if (narrowedType) return narrowedType;
      return this.lookup(name)?.type;
    };
    // Имя, путь `Объект.Свойство` или вызов `Объект.Получить(Ключ)`, к
    // которому применяется сужение. Для вызова помним и само выражение —
    // его тип пересчитывается в текущем состоянии потока.
    const narrowableTarget = (expr: A.Expr): { name: string; path: string | null; call?: A.Expr } | null => {
      if (expr.kind === "NameExpression") return { name: expr.name, path: null };
      const path = propertyPathOf(expr);
      if (path) return { name: path, path };
      const callKey = callPathOf(expr);
      if (callKey) return { name: callKey, path: callKey, call: expr };
      return null;
    };
    const typeOfTarget = (t: { name: string; path: string | null; call?: A.Expr }): T.Type | undefined => {
      if (!t.path) return baseType(t.name);
      // Уже сужено по пути — берём из потока; иначе берём объявленный тип поля.
      const fromFlow = this.pathType(t.path);
      if (fromFlow) return fromFlow;
      if (t.call) {
        // Путь-вызов: `Р.Получить(Ключ)` — тип вызова без самого сужения
        // (временно снимаем сужение пути, чтобы не читать его же).
        const savedPaths = this.flow.paths;
        if (savedPaths) {
          const copy = new Map(savedPaths);
          copy.delete(t.path);
          this.flow.paths = copy;
        }
        try {
          return this.checkExpr(t.call);
        } finally {
          this.flow.paths = savedPaths;
        }
      }
      const obj = t.name.split(".")[0]!;
      const objType = baseType(obj);
      return objType ? this.propertyTypeFor(objType, t.name.split(".")[1]!) ?? undefined : undefined;
    };
    const putTarget = (t: { name: string; path: string | null }, ty: T.Type): void => {
      if (t.path) paths.set(t.path, ty);
      else env.set(t.name.toLowerCase(), ty);
    };
    if (cond.kind === "BinaryExpression" && (cond.operator === "И" || cond.operator === "Или")) {
      // For `И` in a true branch, narrow both sides; for `Или`, stop.
      if ((cond.operator === "И" && !negate) || (cond.operator === "Или" && negate)) {
        this.narrowInto(cond.left, env, negate, narrowed, paths);
        this.narrowInto(cond.right, env, negate, narrowed, paths);
      }
      return;
    }
    if (cond.kind === "UnaryExpression" && cond.operator === "Не") {
      this.narrowInto(cond.operand, env, !negate, narrowed, paths);
      return;
    }
    // x <> Неопределено / x = Неопределено
      if (cond.kind === "BinaryExpression" && (cond.operator === "=" || cond.operator === "<>")) {
        const leftT = narrowableTarget(cond.left);
        const rightT = narrowableTarget(cond.right);
        const target = leftT ?? rightT;
        const other = leftT ? cond.right : rightT ? cond.left : null;
        if (target && other && other.kind === "UndefinedLiteral") {
          const nonUndef = cond.operator === "=" ? negate : !negate;
          const bt = typeOfTarget(target);
          if (bt !== undefined) {
            putTarget(target, nonUndef ? removeUndefined(bt) : addUndefined(bt));
          }
          return;
        }
        // ТипЗнч(x) = Тип("Строка")
        const lhs = cond.left;
        const rhs = cond.right;
        if (
          lhs.kind === "CallExpression" &&
          lhs.callee.kind === "NameExpression" &&
          lhs.callee.name.toLowerCase() === "типзнч" &&
          lhs.args.length === 1 &&
          lhs.args[0]!.kind === "NameExpression" &&
          rhs.kind === "CallExpression" &&
          rhs.callee.kind === "NameExpression" &&
          rhs.callee.name.toLowerCase() === "тип" &&
          rhs.args.length === 1 &&
          rhs.args[0]!.kind === "StringLiteral"
        ) {
          const typeName = rhs.args[0]!.value;
          const name = lhs.args[0]!.name;
          const t = typeFromTypeName(typeName);
          const bt = baseType(name);
          if (t && bt !== undefined) {
            const narrowedType = narrowToType(bt, t);
            if (!negate) {
              env.set(name.toLowerCase(), narrowedType);
            } else {
              // Negation: keep only the union members that are not the target.
              env.set(name.toLowerCase(), excludeType(bt, t));
            }
          }
          return;
        }
      }
    // ЗначениеЗаполнено(x)
    if (
      cond.kind === "CallExpression" &&
      cond.callee.kind === "NameExpression" &&
      cond.callee.name.toLowerCase() === "значениезаполнено" &&
      cond.args.length === 1 &&
      cond.args[0]!.kind === "NameExpression" &&
      !negate
    ) {
      const name = cond.args[0]!.name;
      const bt = baseType(name);
      if (bt !== undefined) env.set(name.toLowerCase(), narrowFilled(bt));
    }
  }

  // ===== helpers =====

  private declaredType(declared: T.Type | null): T.Type {
    return declared ?? T.ANY;
  }

  /**
   * Merge a declared collection type with the initializer's inferred type.
   * For `X: Массив<Строка> = Новый Массив` the initializer alone yields
   * `Массив` (no element info), so the declared generic wins.
   */
  private combineDeclared(declared: T.Type, init: T.Type): T.Type {
    if (declared.kind === "Generic" && (init.kind === "Collection" || init.kind === "Generic")) {
      return declared;
    }
    return declared;
  }

  private implicitAny(span: Span, name: string): T.Type {    if (this.options.strict) {
      this.diagnostics.error(
        span,
        `Не удалось вывести тип "${name}" (implicit any) в строгом режиме`,
        "E3011",
      );
    }
    return T.ANY;
  }

  /**
   * Строгий режим сильнее `compat`: плагин запускает сервер с обоими флагами
   * (`--compat --strict`), и `compat` не должен глушить ошибки `strict`.
   */
  private ensureAssignable(source: T.Type, target: T.Type, span: Span, what: string): void {
    // В режиме совместимости (без strict) 1С динамика не ловится строго:
    // несовпадение типов при присваивании — предупреждение, а не ошибка.
    if (this.compat && !this.options.strict) {
      if (isKnownConflict(source, target)) {
        this.diagnostics.warning(
          span,
          `Возможно несовпадение типов: ${what} — ${T.typeToString(target)} / ${T.typeToString(source)}`,
          "W3000",
        );
      }
      return;
    }
    if (!T.isAssignable(source, target)) {
      this.diagnostics.error(
        span,
        `Несовместимые типы: ${what} — ожидался ${T.typeToString(target)}, получен ${T.typeToString(source)}`,
        "E3000",
      );
    }
  }

  private ensureNumeric(t: T.Type, span: Span, what: string): void {
    if (t.kind === "Any" || t.kind === "Unknown") return;
    this.ensureAssignable(t, T.NUMBER, span, what);
  }
}

/**
 * Compute the reachable type of a function body. If every reachable path
 * ends with `Возврат`, the body is exhaustive. A `Возврат` followed by more
 * statements makes the rest unreachable.
 */
function bodyAlwaysReturns(body: A.Statement[]): boolean {
  for (let i = 0; i < body.length; i++) {
    const s = body[i]!;
    if (s.kind === "ReturnStatement") return true;
    if (s.kind === "IfStatement") {
      const branchesReturn = s.branches.every((b) => bodyAlwaysReturns(b.body));
      const elseReturns = s.elseBody ? bodyAlwaysReturns(s.elseBody) : false;
      if (branchesReturn && elseReturns) return true;
    }
    if (s.kind === "TryStatement") {
      // Conservative: both try and catch must return.
      if (bodyAlwaysReturns(s.tryBody) && bodyAlwaysReturns(s.catchBody)) return true;
    }
  }
  return false;
}

/** Имена, объявленные внутри тела (параметры/переменные/вложенные функции). */
/** Одно-инструкционное тело лямбды-выражения: `Возврат <expr>`. */
function retStmt(value: A.Expr): A.ReturnStatement {
  return { kind: "ReturnStatement", value, span: value.span };
}

/**
 * Имена, объявленные внутри тела как локальные (объявления/циклы/вложенные
 * функции). Присваивания (`X = …`) сюда не входят: если `X` — внешняя
 * переменная, это запись в захваченную переменную, а не объявление локальной.
 */
function declaredLocalsOf(body: A.Statement[]): Set<string> {
  const out = new Set<string>();
  const visit = (stmts: A.Statement[]): void => {
    for (const s of stmts) {
      if (s.kind === "VarDeclStatement") out.add(s.name.toLowerCase());
      else if (s.kind === "LegacyVarDecl") for (const n of s.names) out.add(n.toLowerCase());
      else if (s.kind === "NestedRoutine") out.add(s.routine.name.toLowerCase());
      else if (s.kind === "IfStatement") {
        for (const b of s.branches) visit(b.body);
        if (s.elseBody) visit(s.elseBody);
      } else if (s.kind === "TryStatement") {
        visit(s.tryBody);
        visit(s.catchBody);
      } else if (s.kind === "WhileStatement" || s.kind === "ForStatement" || s.kind === "ForEachStatement") {
        if (s.kind === "ForStatement" || s.kind === "ForEachStatement") out.add(s.variable.toLowerCase());
        visit(s.body);
      }
    }
  };
  visit(body);
  return out;
}

function declaredNamesOf(body: A.Statement[]): Set<string> {
  const out = new Set<string>();
  const visit = (stmts: A.Statement[]): void => {
    for (const s of stmts) {
      if (s.kind === "VarDeclStatement") out.add(s.name.toLowerCase());
      else if (s.kind === "LegacyVarDecl") for (const n of s.names) out.add(n.toLowerCase());
      else if (s.kind === "AssignStatement" && s.target.kind === "NameExpression") {
        out.add(s.target.name.toLowerCase());
      } else if (s.kind === "NestedRoutine") out.add(s.routine.name.toLowerCase());
      else if (s.kind === "IfStatement") {
        for (const b of s.branches) visit(b.body);
        if (s.elseBody) visit(s.elseBody);
      } else if (s.kind === "TryStatement") {
        visit(s.tryBody);
        visit(s.catchBody);
      } else if (
        s.kind === "WhileStatement" ||
        s.kind === "ForStatement" ||
        s.kind === "ForEachStatement"
      ) {
        if (s.kind === "ForStatement" || s.kind === "ForEachStatement") {
          out.add(s.variable.toLowerCase());
        }
        visit(s.body);
      }
    }
  };
  visit(body);
  return out;
}

/** Whether the body contains at least one `Возврат` (any depth). */
function bodyHasReturn(body: A.Statement[]): boolean {
  for (const s of body) {
    if (s.kind === "ReturnStatement") return true;
    if (s.kind === "IfStatement") {
      if (s.branches.some((b) => bodyHasReturn(b.body))) return true;
      if (s.elseBody && bodyHasReturn(s.elseBody)) return true;
    } else if (s.kind === "TryStatement") {
      if (bodyHasReturn(s.tryBody) || bodyHasReturn(s.catchBody)) return true;
    } else if (s.kind === "WhileStatement" || s.kind === "ForStatement" || s.kind === "ForEachStatement") {
      if (bodyHasReturn(s.body)) return true;
    }
  }
  return false;
}

/** `Объект.Свойство` → "объект.свойство" (lowercase), либо null. */
function propertyPathOf(expr: A.Expr): string | null {
  if (expr.kind !== "PropertyAccessExpression") return null;
  const obj = expr.object;
  if (obj.kind !== "NameExpression") return null;
  return `${obj.name.toLowerCase()}.${expr.property.toLowerCase()}`;
}

/**
 * Нормализованный «путь вызова» для сужения: `Р.Получить(Ключ)` →
 * `р.получить(ключ)` (нижний регистр, аргументы — имена/свойства/литералы).
 * `null` — не вызов метода с простыми аргументами.
 */
function callPathOf(expr: A.Expr): string | null {
  if (expr.kind !== "CallExpression") return null;
  if (expr.callee.kind !== "PropertyAccessExpression") return null;
  const obj = expr.callee.object;
  if (obj.kind !== "NameExpression") return null;
  const args: string[] = [];
  for (const a of expr.args) {
    const t = argKeyOf(a);
    if (t === null) return null;
    args.push(t);
  }
  return `${obj.name.toLowerCase()}.${expr.callee.property.toLowerCase()}(${args.join(",")})`;
}

/**
 * Есть ли в теле вызов `Объект.Вставить(Арг, …)`, чей нормализованный ключ
 * совпадает с `key` (ключ `Получить`). Смотрим в т.ч. вложенные ветвления.
 */
function bodyInsertsKey(body: A.Statement[], key: string): boolean {
  const want = insertKeyFor(key);
  if (!want) return false;
  let found = false;
  const visit = (stmts: A.Statement[]): void => {
    for (const s of stmts) {
      if (found) return;
      if (s.kind === "CallStatement" || s.kind === "AssignStatement") {
        const call = s.kind === "CallStatement" ? s.call : s.value;
        if (call.kind === "CallExpression" && call.callee.kind === "PropertyAccessExpression") {
          const p = call.callee.property.toLowerCase();
          if (p === "вставить" && call.callee.object.kind === "NameExpression" && call.args.length > 0) {
            const a = call.args[0]!;
            const ak = argKeyOf(a);
            if (ak !== null && `${call.callee.object.name.toLowerCase()}.вставить(${ak})` === want) {
              found = true;
              return;
            }
          }
        }
      }
      if (s.kind === "IfStatement") {
        for (const b of s.branches) visit(b.body);
        if (s.elseBody) visit(s.elseBody);
      } else if (s.kind === "TryStatement") {
        visit(s.tryBody);
        visit(s.catchBody);
      } else if (s.kind === "WhileStatement" || s.kind === "ForStatement" || s.kind === "ForEachStatement") {
        visit(s.body);
      }
    }
  };
  visit(body);
  return found;
}

/** `р.получить(ключ)` → `р.вставить(ключ)` (тот же объект и аргумент). */
function insertKeyFor(getKey: string): string | null {
  const m = /^([^.(]+)\.получить\((.+)\)$/.exec(getKey);
  return m ? `${m[1]}.вставить(${m[2]})` : null;
}

/** Нормализованный аргумент для сравнения вызовов (`Ключ` → `ключ`, `"a"` → `"a"`). */
function argKeyOf(expr: A.Expr): string | null {
  if (expr.kind === "NameExpression") return expr.name.toLowerCase();
  if (expr.kind === "StringLiteral") return `"${expr.value}"`;
  if (expr.kind === "NumberLiteral") return String(expr.value);
  if (expr.kind === "PropertyAccessExpression") {
    const p = propertyPathOf(expr);
    return p;
  }
  return null;
}

/** Range of the property part of `Объект.Свойство` (last segment). */
function propertySpan(span: Span, property: string): Span {
  const start = { ...span.start, offset: span.end.offset - property.length, column: span.end.column - property.length };
  return { file: span.file, start, end: span.end };
}

function addUndefined(t: T.Type): T.Type {
  return T.union([t, T.UNDEFINED]);
}

function removeUndefined(t: T.Type): T.Type {
  if (t.kind === "Union") {
    const rest = t.members.filter((m) => m.kind !== "Undefined" && m.kind !== "Null");
    return rest.length === 0 ? T.NEVER : T.union(rest);
  }
  if (t.kind === "Undefined") return T.NEVER;
  return t;
}

/** `ЗначениеЗаполнено(x)` narrows to non-empty value of the given type. */
function narrowFilled(t: T.Type): T.Type {
  if (t.kind === "Union") {
    const rest = t.members.filter((m) => m.kind !== "Undefined" && m.kind !== "Null");
    return rest.length === 0 ? T.NEVER : T.union(rest);
  }
  if (t.kind === "Undefined" || t.kind === "Null") return T.NEVER;
  return t;
}

/** Narrow a union/mono type to the named `Тип("...")` kind. */
function narrowToType(t: T.Type, target: T.Type): T.Type {
  if (t.kind === "Union") {
    const matching = t.members.filter((m) => T.isAssignable(m, target) || T.isAssignable(target, m));
    return matching.length > 0 ? T.union(matching) : target;
  }
  return target;
}

/** Remove members matching the given type from a union (negated narrowing). */
function excludeType(t: T.Type, target: T.Type): T.Type {
  if (t.kind === "Union") {
    const rest = t.members.filter((m) => !(T.isAssignable(m, target) || T.isAssignable(target, m)));
    return rest.length > 0 ? T.union(rest) : T.NEVER;
  }
  return t;
}

function typeFromTypeName(name: string): T.Type | null {
  return resolveTypeName([name]);
}

/**
 * `ТекстЗапроса<{ … }>` → колонки результата (структура), иначе `null`.
 * В `.bsl` `ТекстЗапроса` стирается до `Строка` — это только тип-контракт.
 */
function queryKindOfTypeExpr(te: A.TypeExpr): T.StructType | null {
  if (te.kind !== "GenericType") return null;
  if (te.name.parts.length !== 1) return null;
  if (te.name.parts[0]!.toLowerCase() !== "текстзапроса") return null;
  const arg = te.args[0];
  return arg && arg.kind === "StructType" ? structFromFields(arg.fields) : null;
}

/** Развернуть `ТекстЗапроса<ИмяПсевдонима>` через объявления типов. */
function queryColumnsOfTypeExpr(
  te: A.TypeExpr,
  aliases: Map<string, { decl: A.TypeAliasDecl }>,
): T.StructType | null {
  if (te.kind !== "GenericType" || te.name.parts.length !== 1) return null;
  if (te.name.parts[0]!.toLowerCase() !== "текстзапроса") return null;
  let arg = te.args[0];
  const seen = new Set<string>();
  while (arg && arg.kind === "NamedType" && arg.parts.length === 1) {
    const key = arg.parts[0]!.toLowerCase();
    if (seen.has(key)) return null;
    seen.add(key);
    arg = aliases.get(key)?.decl.type;
  }
  return arg && arg.kind === "StructType" ? structFromFields(arg.fields) : null;
}

/** Колонка результата запроса: поле структуры (без опциональности). */
function queryColumnType(columns: T.StructType, name: string): T.Type | null {
  return columns.fields.get(name.toLowerCase())?.type ?? null;
}

/** `Структура<{ … }>` в модели типов чекера. */
function structFromFields(fields: A.StructFieldType[]): T.StructType {
  const map = new Map<string, T.StructField>();
  for (const f of fields) {
    const type = resolveTypeExprForQuery(f.type);
    map.set(f.name.toLowerCase(), {
      name: f.name,
      key: f.name.toLowerCase(),
      type: f.optional ? T.union([type, T.UNDEFINED]) : type,
      optional: f.optional ?? false,
    });
  }
  return { kind: "Struct", fields: map };
}

/** Тип в аннотации → модель типов чекера (для колонок запроса). */
function resolveTypeExprForQuery(te: A.TypeExpr): T.Type {
  switch (te.kind) {
    case "NamedType": {
      if (te.parts.length === 1) {
        const name = te.parts[0]!;
        const prim = QUERY_PRIMITIVES[name.toLowerCase()];
        if (prim) return prim;
        const resolved = resolveTypeName(te.parts);
        return resolved ?? T.ANY;
      }
      return resolveTypeName(te.parts) ?? T.ANY;
    }
    case "GenericType":
      if (te.name.parts.length === 1) {
        const n = te.name.parts[0]!.toLowerCase();
        if (n === "массив") {
          return { kind: "Collection", name: "Массив", element: te.args[0] ? resolveTypeExprForQuery(te.args[0]) : undefined };
        }
      }
      return T.ANY;
    case "StructType":
      return structFromFields(te.fields);
    case "UnionType":
      return T.union(te.members.map(resolveTypeExprForQuery));
    case "FuncType":
      return T.ANY;
  }
}

/** Колонки запроса → структура «как поля выборки» (LSP/playground). */
function queryColumnsToStruct(columns: ResultColumn[], resolveRef?: (ref: string) => T.Type): T.StructType | null {
  const fields = new Map<string, T.StructField>();
  let known = false;
  for (const c of columns) {
    const type = columnTypeToChecker(c.type, resolveRef);
    if (c.type.kind !== "dynamic") known = true;
    fields.set(c.name.toLowerCase(), { name: c.name, key: c.name.toLowerCase(), type, optional: false });
  }
  return known ? { kind: "Struct", fields } : null;
}

/**
 * Тип колонки запроса → модель типов чекера. `resolveRef` — тип ссылочной
 * колонки (`Справочник.Номенклатура` → `СправочникСсылка.Номенклатура` из
 * `#1c`-привязок деклараций); без него ссылка — `Любой`.
 */
function columnTypeToChecker(t: ColumnType, resolveRef?: (ref: string) => T.Type): T.Type {
  switch (t.kind) {
    case "primitive":
      switch (t.name) {
        case "Строка":
          return T.STRING;
        case "Число":
          return T.NUMBER;
        case "Булево":
          return T.BOOLEAN;
        case "Дата":
          return T.DATE;
        case "Неопределено":
          return T.UNDEFINED;
        case "Null":
          return T.NULL;
      }
      return T.ANY;
    case "dynamic":
      return T.ANY;
    case "union":
      return T.union(t.members.map((m) => columnTypeToChecker(m, resolveRef)));
    case "ref":
      return resolveRef ? resolveRef(t.ref) : T.ANY;
  }
}

/** Имя метки текста: `ТекстЗапроса_<Модуль>_<Строка>`. */
export function queryTypeName(file: string, line: number): string {
  const base = file.split(/[\\/]/).pop() ?? "Модуль";
  const name = base.replace(/\.[^.]+$/, "").replace(/[^A-Za-zА-Яа-яЁё0-9_]/g, "_");
  return `${name}_${line}`;
}

/** Литерал начинается с `ВЫБРАТЬ` (слово целиком) — это текст запроса. */
// `\b` в JS — ASCII-word, поэтому граница слова проверяется явными классами.
const QUERY_LITERAL_RE = /^\s*ВЫБРАТЬ(?![A-Za-zА-Яа-яЁё0-9_])/iu;

const QUERY_PRIMITIVES: Record<string, T.Type> = {
  строка: T.STRING,
  число: T.NUMBER,
  булево: T.BOOLEAN,
  дата: T.DATE,
  неопределено: T.UNDEFINED,
  null: T.NULL,
  любой: T.ANY,
};

export function check(file: A.SourceFile, options: CheckOptions, diagnostics = new DiagnosticBag()): DiagnosticBag {
  new Checker(diagnostics, options).checkModule(file);
  return diagnostics;
}

/** Тип литерала массива `[ … ]`: `Массив<объединение типов элементов>`. */
function arrayLiteralType(elemTypes: T.Type[]): T.Type {
  if (elemTypes.length === 0) return { kind: "Collection", name: "Массив" };
  const union = elemTypes.length === 1 ? elemTypes[0]! : T.union(elemTypes);
  return { kind: "Generic", name: "Массив", args: [union] };
}

/** Тип — `Дата` (в т.ч. внутри объединения, целиком состоящего из Даты). */
function isDate(t: T.Type): boolean {
  return t.kind === "Primitive" && t.name === "Дата";
}

/** Тип — число (может оказаться числом: `Число`/`Любой`/объединение). */
function isNumberish(t: T.Type): boolean {
  if (t.kind === "Any" || t.kind === "Unknown") return true;
  if (t.kind === "Primitive") return t.name === "Число";
  if (t.kind === "Union") return t.members.every(isNumberish);
  return false;
}

/** Число/Дата (и «Любой», который может оказаться числом). */
function isNumericish(t: T.Type): boolean {
  if (t.kind === "Any" || t.kind === "Unknown") return true;
  if (t.kind === "Primitive") return t.name === "Число" || t.name === "Дата";
  if (t.kind === "Union") return t.members.every(isNumericish);
  return false;
}

/**
 * Тип, который можно обойти `Для Каждого … Из`: коллекции платформы
 * (Массив/ТаблицаЗначений/ДеревоЗначений/…), `Generic`, структуры, результаты
 * запросов. Примитивы и `Неопределено` — нет.
 */
function isIterableType(t: T.Type): boolean {
  if (t.kind === "Collection" || t.kind === "Generic" || t.kind === "Struct" || t.kind === "QueryResult") return true;
  if (t.kind === "Union") return t.members.some(isIterableType);
  return false;
}

/**
 * Мягкая совместимость для режима `--compat`: `Неопределено`, `Любой`,
 * `Неизвестный` и `Никогда` совместимы с любым типом (динамика 1С).
 */
function isCompatibleSoft(source: T.Type, target: T.Type): boolean {
  if (isSoftType(source) || isSoftType(target)) return true;
  if (T.isAssignable(source, target)) return true;
  if (source.kind === "Union" && source.members.every((m) => isCompatibleSoft(m, target))) return true;
  if (target.kind === "Union" && target.members.some((m) => isCompatibleSoft(source, m))) return true;
  return false;
}

/** Конфликт известных типов (без `Любой`/`Неопределено` с обеих сторон). */
function isKnownConflict(source: T.Type, target: T.Type): boolean {
  if (isSoftType(source) || isSoftType(target)) return false;
  if (source.kind === "Union" || target.kind === "Union") return false;
  return !T.isAssignable(source, target);
}

function isSoftType(t: T.Type): boolean {
  return t.kind === "Any" || t.kind === "Unknown" || t.kind === "Undefined" || t.kind === "Never";
}
