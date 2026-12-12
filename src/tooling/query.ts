// Минимальный парсер текста запроса 1С: результат — колонки с типами.
//
// Покрывает MVP: `ВЫБРАТЬ [РАЗЛИЧНЫЕ] [ПЕРВЫЕ n] <список> ИЗ <источник>
// [КАК псевдоним] [СОЕДИНЕНИЕ …] [ГДЕ …] [СГРУППИРОВАТЬ ПО …]`.
// Колонки: `Псевдоним.Реквизит [КАК Имя]`, агрегаты, `ВЫРАЗИТЬ(x КАК Тип)`.
// Типы колонок требуют модели метаданных — она передаётся извне.

export type ColumnType =
  | { kind: "primitive"; name: "Строка" | "Число" | "Булево" | "Дата" | "Неопределено" | "Null" }
  | { kind: "ref"; ref: string }
  | { kind: "dynamic" }
  | { kind: "union"; members: ColumnType[] };

export interface ResultColumn {
  name: string;
  type: ColumnType;
}

export interface ParsedQuery {
  columns: ResultColumn[];
  sources: { alias: string; table: string }[];
  /** Имя временной таблицы, если запрос заканчивается `ПОМЕСТИТЬ`. */
  into?: string;
  errors: string[];
  /** Типы временных таблиц пакета: имя (в нижнем регистре) → колонки. */
  tempTables?: Map<string, ResultColumn[]>;
}

export interface MetadataModel {
  /** Поля таблицы по платформенному имени, ключ — в нижнем регистре. */
  tableColumns(table: string): Map<string, ColumnType> | null;
  /**
   * Поля ссылочного типа (`СправочникСсылка.Номенклатура`) — для разыменования
   * `Ссылка.Поле` в запросе.
   */
  refColumns?(ref: string): Map<string, ColumnType> | null;
  /**
   * Колонка таблицы в исходном написании (`СуммаОстаток`): в декларациях у
   * суммируемого ресурса «Сумма» в `Остатки` колонка зовётся `СуммаОстаток`.
   * Если точного имени нет, но есть такая — берётся она (с `Любой` в
   * объединении, т.к. в тексте могло быть и голое имя).
   */
  displayName?(table: string, lowerName: string): string | null;
}

// ===== лексер =====

type TokKind = "ident" | "string" | "number" | "param" | "punct" | "keyword" | "date" | "eof";

interface Tok {
  kind: TokKind;
  text: string;
  key: string;
}

const KEYWORDS = new Set([
  "выбрать", "различные", "первые", "как", "из", "где", "сгруппировать", "по",
  "упорядочить", "иметь", "для", "изменения", "внутреннее", "левое", "правое",
  "полное", "соединение", "объединение", "все", "в", "и", "или", "не", "между",
  "есть", "null", "поместить", "уничтожить", "дополнить", "индексировать",
  "выбор", "когда", "тогда", "иначе", "конец", "значение", "ссылка",
]);

const AGGREGATES = new Set(["сумма", "количество", "максимум", "минимум", "среднее"]);
/**
 * Функции 1С, чей тип выводится из аргументов:
 * `ЕСТЬNULL(x, y)` — `x` без `Null` | `y`; `ЕСТЬNULLБЕЗ`/`ЕСТЬNULL` также
 * `x` |
 * `y`; `ПРЕДСТАВЛЕНИЕ(x)` — строка; `ЗНАЧЕНИЕ(...)` — ссылка метаданных.
 */
const FUNCTIONS_KEEP_ARG = new Set(["естьnull", "естьnullбез"]);

/** Тип без `Null` и `Неопределено` (для `ЕСТЬNULL`). */
function withoutNull(t: ColumnType): ColumnType {
  if (t.kind !== "union") return t.kind === "primitive" && (t.name === "Null" || t.name === "Неопределено") ? { kind: "dynamic" } : t;
  const rest = t.members.filter((m) => !(m.kind === "primitive" && (m.name === "Null" || m.name === "Неопределено")));
  return rest.length === 0 ? { kind: "dynamic" } : rest.length === 1 ? rest[0]! : { kind: "union", members: rest };
}

/**
 * Объединение типов без дублей. `dynamic` (неизвестный) в объединении
 * побеждает: иначе `ЕСТЬNULL(НеизвестноеПоле, 0)` маскировался бы как `Число`
 * и ошибка поля не была бы видна.
 */
function unionOf(types: ColumnType[]): ColumnType {
  if (types.some((t) => t.kind === "dynamic")) return { kind: "dynamic" };
  const concrete = types;
  const members: ColumnType[] = [];
  for (const t of concrete) {
    const list = t.kind === "union" ? t.members : [t];
    for (const m of list) {
      if (!members.some((x) => columnTypeKey(x) === columnTypeKey(m))) members.push(m);
    }
  }
  if (members.length === 0) return { kind: "dynamic" };
  if (members.length === 1) return members[0]!;
  return { kind: "union", members };
}

function columnTypeKey(t: ColumnType): string {
  return t.kind === "ref" ? `ref:${t.ref.toLowerCase()}` : t.kind === "primitive" ? `p:${t.name}` : "dynamic";
}

/** «Строгая» `ПеречислениеСсылка.X` → `Перечисления.X` (имя платформенной модели). */
function canonicalRef(ref: string): string {
  return ref.replace(/^ПеречислениеСсылка\./i, "Перечисления.");
}

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const push = (kind: TokKind, text: string): void => {
    out.push({ kind, text, key: text.toLowerCase() });
  };
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (ch === '"') {
      // Строковый литерал 1С: `""` внутри — экранированная кавычка.
      let text = "";
      i++;
      while (i < src.length) {
        if (src[i] === '"') {
          if (src[i + 1] === '"') {
            text += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        text += src[i++];
      }
      push("string", text);
      continue;
    }
    if (ch === "&") {
      let text = "&";
      i++;
      while (i < src.length && /[\p{L}\p{N}_]/u.test(src[i]!)) text += src[i++];
      push("param", text);
      continue;
    }
    if (ch === "'") {
      let text = "'";
      i++;
      while (i < src.length && src[i] !== "'") text += src[i++];
      if (src[i] === "'") i++;
      push("date", text);
      continue;
    }
    if (/[\p{L}_]/u.test(ch)) {
      let text = "";
      while (i < src.length && /[\p{L}\p{N}_]/u.test(src[i]!)) text += src[i++];
      const key = text.toLowerCase();
      if ((KEYWORDS.has(key) || key === "значение" || key === "ссылка") && !AGGREGATES.has(key)) {
        push("keyword", text);
      }
      else push("ident", text);
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let text = "";
      while (i < src.length && /[0-9.]/.test(src[i]!)) text += src[i++];
      push("number", text);
      continue;
    }
    if ("(),;.*=<>+-%|[]".includes(ch)) {
      push("punct", ch);
      i++;
      continue;
    }
    i++;
  }
  // `) КАК Т` внутри списка колонок: `Т` — маркер дат в параметрах
  // виртуальных таблиц (`Остатки(&Дата, ) КАК Т`), а не имя колонки.
  for (let i = 0; i < out.length; i++) {
    const t = out[i]!;
    if (t.kind !== "keyword" || t.key !== "как") continue;
    const name = out[i + 1];
    if (name?.kind !== "ident") continue;
    if (out[i - 1]?.kind !== "punct" || out[i - 1]!.text !== ")") continue;
    const sep = out[i + 2];
    const isSeparated = sep === undefined || sep.kind === "eof" || (sep.kind === "punct" && sep.text === ",");
    if (!isSeparated) continue;
    if (!inColumnList(out, i)) continue;
    // Не маркер дат и не `Параметр КАК Поле`: в списке колонок должно быть
    // имя свойства виртуальной таблицы (`Дата`/`Период`), обычно `Период`.
    if (!/^(период|дата)$/i.test(name.text)) continue;
    out[i + 1] = { ...name, kind: "date" };
  }
  push("eof", "");
  return out;
}

/**
 * Находится ли позиция `i` в списке колонок (`ВЫБРАТЬ … ИЗ`): после последнего
 * `ВЫБРАТЬ` и до первого `ИЗ`/`ПОМЕСТИТЬ` на том же уровне.
 */
function inColumnList(toks: Tok[], i: number): boolean {
  let depth = 0;
  for (let j = i - 1; j >= 0; j--) {
    const t = toks[j]!;
    if (t.kind === "punct") {
      if (t.text === ")") depth++;
      else if (t.text === "(") depth--;
      continue;
    }
    if (depth !== 0 || t.kind !== "keyword") continue;
    if (t.key === "выбрать") return true;
    if (t.key === "из" || t.key === "поместить") return false;
  }
  return false;
}

// ===== парсер =====

class QueryParser {
  private pos = 0;
  private readonly aliasToTable = new Map<string, string>();
  /**
   * Разбор идёт по списку колонок `ВЫБРАТЬ … ИЗ`: псевдонимы источников из
   * текущего (и последующих `ИЗ`) там ещё не действуют.
   */
  private inColumnList = false;
  /** Глубина `ВЫБОР…КОНЕЦ` (внутри него `КАК` — не псевдоним колонки). */
  private caseDepth = 0;
  /**
   * Псевдонимы источников этого запроса (`ИЗ`/`СОЕДИНЕНИЕ`), уже разобранные.
   * При разборе списка колонок они ещё не известны, поэтому типы там
   * разрешаются «по виртуальной таблице» — по единственному имени ВТ.
   */
  private sourceTables: string[] = [];


  constructor(
    private readonly toks: Tok[],
    private readonly meta: MetadataModel,
    private readonly tempTables: Map<string, Map<string, ColumnType>>,
    presetAliases: Map<string, string> = new Map(),
  ) {
    for (const [k, v] of presetAliases) this.aliasToTable.set(k, v);
  }

  private cur(): Tok {
    // За пределами потока — «конец», чтобы разбор не падал на краевых случаях.
    return this.toks[this.pos] ?? { kind: "eof", text: "", key: "" };
  }
  private isKw(word: string): boolean {
    const c = this.toks[this.pos];
    return c !== undefined && c.kind === "keyword" && c.key === word;
  }
  private eatKw(word: string): boolean {
    if (this.isKw(word)) {
      this.pos++;
      return true;
    }
    return false;
  }
  private isPunct(text: string): boolean {
    const c = this.toks[this.pos];
    // После конца потока (`pos` перескочил) — ложь, а не падение.
    return c !== undefined && c.kind === "punct" && c.text === text;
  }
  private eatPunct(text: string): boolean {
    if (this.isPunct(text)) {
      this.pos++;
      return true;
    }
    return false;
  }

  parse(): ParsedQuery {
    const errors: string[] = [];
    const sources: { alias: string; table: string }[] = [];
    let columns: ResultColumn[] = [];
    let into: string | undefined;
    // Имя `ПОМЕСТИТЬ` текущего оператора — для `ОБЪЕДИНИТЬ`.
    let part0Into: string | undefined;

    while (this.cur().kind !== "eof") {
      if (this.isKw("уничтожить") || this.isKw("дополнить")) {
        this.pos++;
        this.skipToSemicolon();
        continue;
      }
      if (this.isKw("объединение")) {
        // `ОБЪЕДИНИТЬ [ВСЕ] ВЫБРАТЬ …` — та же временная таблица/результат.
        this.pos++;
        this.eatKw("все");
        const union = this.parseSelect(errors, sources);
        if (part0Into) {
          const unionCols = new Map(union.columns.map((c) => [c.name.toLowerCase(), c.type]));
          const merged = mergeUnion(this.tempTables.get(part0Into.toLowerCase()) ?? new Map(), unionCols);
          this.tempTables.set(part0Into.toLowerCase(), merged);
          into = part0Into;
        } else {
          columns = mergeUnionColumns(columns, union.columns);
        }
        if (this.isPunct(";")) this.pos++;
        continue;
      }
      const part = this.parseSelect(errors, sources);
      if (part.into) {
        this.tempTables.set(
          part.into.toLowerCase(),
          new Map(part.columns.map((c) => [c.name.toLowerCase(), c.type])),
        );
        into = part.into;
        // Текущий оператор `ПОМЕСТИТЬ` — для последующих `ОБЪЕДИНИТЬ`.
        part0Into = part.into;
        columns = [];
      } else {
        part0Into = undefined;
        columns = part.columns;
      }
      if (this.isPunct(";")) this.pos++;
      else if (!part.into && !this.isKw("объединение")) break;
    }
    return { columns, sources, into, errors, tempTables: this.tempTablesAsColumns() };
  }

  /** Временные таблицы пакета в виде колонок (для диагностики). */
  private tempTablesAsColumns(): Map<string, ResultColumn[]> {
    const out = new Map<string, ResultColumn[]>();
    for (const [name, cols] of this.tempTables) {
      out.set(name, [...cols].map(([n, type]) => ({ name: n, type })));
    }
    return out;
  }

  private parseSelect(
    errors: string[],
    sources: { alias: string; table: string }[],
    inSubquery = false,
  ): { columns: ResultColumn[]; into?: string } {
    if (!this.eatKw("выбрать")) return { columns: [] };
    this.eatKw("различные");
    if (this.eatKw("первые")) {
      if (this.cur().kind === "number") this.pos++;
    }
    while (this.eatKw("разрешенные")) {
      /* не используется, на всякий случай */
    }

    const exprs: { name: string; type: ColumnType }[] = [];
    // Список колонок идёт до `ИЗ`: псевдонимы самого запроса ещё не известны.
    // Псевдонимы предыдущих запросов пакета (`ВТ`) — убираем на время списка,
    // иначе `Р.Поле` может случайно совпасть с чужим псевдонимом.
    this.inColumnList = true;
    this.sourceTables = [];
    for (;;) {
      if (this.isPunct("*")) {
        this.pos++;
        exprs.push({ name: "*", type: { kind: "dynamic" } });
      } else {
        const expr = this.parseExpr();
        const asName = this.takeAsName();
        // Имя без `КАК`: у цепочки `А.Поле` — последний сегмент; у выражения
        // (`СУММА(…)`, литерал, подзапрос) — «Колонка».
        exprs.push({ name: asName ?? (expr.name || "Колонка"), type: expr.type });
      }
      if (!this.eatPunct(",")) break;
    }
    this.inColumnList = false;

    let into: string | undefined;
    if (this.eatKw("поместить")) {
      into = this.cur().text;
      this.pos++;
    }

    if (this.eatKw("из")) {
      this.parseSource(sources);
      while (
        this.isKw("внутреннее") ||
        this.isKw("левое") ||
        this.isKw("правое") ||
        this.isKw("полное") ||
        this.isKw("соединение")
      ) {
        if (!this.isKw("соединение")) this.pos++;
        this.eatKw("соединение");
        this.parseSource(sources);
        if (this.eatKw("по")) {
          this.skipUntil(["где", "сгруппировать", "упорядочить", "иметь", "объединение"]);
        }
      }
    }

    // Подзапрос возвращается на `)` — секции `ГДЕ…` не доедаем; корневой
    // запрос пропускает остаток до `;`.
    if (!inSubquery) this.skipToSemicolon();

    const columns = exprs
      .filter((e) => e.name !== "*")
      .map((e) => ({ name: e.name, type: e.type }));
    if (exprs.some((e) => e.name === "*")) errors.push("`*` в списке колонок — типы неизвестны");
    return { columns, into };
  }

  /** Если следующий токен — `КАК` с идентификатором, съесть и вернуть имя. */
  private takeAsName(): string | null {
    // `ВЫБОР КОГДА <x> ТОГДА …`: `КАК` здесь может быть вложенным — его
    // забирает `parseCase`, а не имя колонки.
    if (this.caseDepth > 0) return null;
    if (!this.isKw("как")) return null;
    const next = this.toks[this.pos + 1];
    if (!next || (next.kind !== "ident" && next.kind !== "keyword")) return null;
    this.pos += 2;
    return next.text;
  }

  private parseSource(sources: { alias: string; table: string }[]): void {
    // `ИЗ &Утерянные КАК У` — параметр-таблица: колонки неизвестны.
    if (this.cur().kind === "param") {
      const table = this.cur().text;
      this.pos++;
      let alias = table;
      if (this.eatKw("как")) {
        alias = this.cur().text;
        this.pos++;
      }
      sources.push({ alias, table });
      this.aliasToTable.set(alias.toLowerCase(), table);
      return;
    }
    const parts: string[] = [this.cur().text];
    this.pos++;
    while (this.isPunct(".") && this.toks[this.pos + 1]?.kind === "ident") {
      this.pos++;
      parts.push(this.cur().text);
      this.pos++;
    }
    const table = parts.join(".");
    // Виртуальная таблица регистра: `РегистрНакопления.X.Остатки(&П…)`.
    let args = "";
    if (this.isPunct("(")) {
      const from = this.pos;
      let depth = 0;
      do {
        if (this.isPunct("(")) depth++;
        else if (this.isPunct(")")) depth--;
        this.pos++;
      } while (depth > 0 && this.cur().kind !== "eof");
      args = this.toks
        .slice(from, this.pos)
        .map((t) => t.text)
        .join("");
    }
    let alias = parts[parts.length - 1]!;
    if (this.eatKw("как")) {
      alias = this.cur().text;
      this.pos++;
    }
    sources.push({ alias, table: table + args });
    if (!this.aliasToTable.has(alias.toLowerCase())) this.aliasToTable.set(alias.toLowerCase(), table);
    this.sourceTables.push(table);
  }

  private parseExpr(): { name: string; type: ColumnType } {
    const t = this.cur();
    if (t.kind === "string") {
      this.pos++;
      return { name: "", type: { kind: "primitive", name: "Строка" } };
    }
    if (t.kind === "number") {
      this.pos++;
      return { name: "", type: { kind: "primitive", name: "Число" } };
    }
    if (t.kind === "date") {
      this.pos++;
      return { name: "", type: { kind: "primitive", name: "Дата" } };
    }
    if (t.kind === "keyword" && t.key === "null") {
      this.pos++;
      return { name: "", type: { kind: "primitive", name: "Null" } };
    }
    // `ИСТИНА`/`ЛОЖЬ` — булевы литералы запроса.
    if (t.kind === "ident" && /^(истина|ложь)$/i.test(t.text)) {
      this.pos++;
      return { name: "", type: { kind: "primitive", name: "Булево" } };
    }
    // `ВЫБОР КОГДА … ТОГДА … [ИНАЧЕ …] КОНЕЦ` — объединение типов ветвей.
    if (t.kind === "keyword" && t.key === "выбор") return this.parseCase();

    if (t.kind === "param") {
      this.pos++;
      return { name: t.text, type: { kind: "dynamic" } };
    }
    // `ЗНАЧЕНИЕ(Справочник.Номенклатура.ПустаяСсылка)` — тип ссылки.
    if (t.kind === "keyword" && t.key === "значение") {
      const next = this.toks[this.pos + 1];
      if (next !== undefined && next.kind === "punct" && next.text === "(") {
        return this.parseMetadataValue();
      }
    }
    // `ССЫЛКА Справочник.X.Значение` — литерал ссылки.
    if (t.kind === "keyword" && t.key === "ссылка") {
      const ref = this.parseRefLiteral();
      return { name: "", type: ref.type };
    }
    if (this.isPunct("(")) {
      const openedAt = this.pos;
      this.pos++;
      // Скалярный подзапрос `(ВЫБРАТЬ …)`.
      if (this.isKw("выбрать")) {
        // Псевдонимы подзапроса (свой `ИЗ`) — отдельные: не заражаем внешний.
        const outerAliases = this.aliasToTable;
        const saved = [...outerAliases];
        const sub = this.parseSelect([], [], true);
        this.eatPunct(")");
        // `parseSelect` подзапроса доходит до `)`; после него может идти
        // внешнее `КАК Имя` — восстанавливаем оставшуюся часть внешнего запроса.
        outerAliases.clear();
        for (const [k, v] of saved) outerAliases.set(k, v);
        return { name: "", type: sub.columns[0]?.type ?? { kind: "dynamic" } };
      }
      const inner = this.parseExpr();
      this.eatPunct(")");
      this.pos = this.pos > openedAt ? this.pos : openedAt + 1;
      return { name: "", type: inner.type };
    }

    return this.parseChain();
  }

  private parseChain(): { name: string; type: ColumnType } {
    const chainStart = this.pos;
    const chain = this.parseDottedName();
    if (this.isPunct("(")) return this.parseCall(chain, chainStart);
    return this.resolveChain(chain);
  }



  /** Собирает `Имя.Имя.Имя` без разбора значения. */
  private parseDottedName(): string[] {
    const parts: string[] = [this.cur().text];
    this.pos++;
    while (this.isPunct(".") && this.toks[this.pos + 1]) {
      this.pos++;
      parts.push(this.cur().text);
      this.pos++;
    }
    return parts;
  }

  /**
   * Вызов `Имя(…)`: `ВЫРАЗИТЬ(x КАК Тип)`, агрегаты, функции (тип — динамический,
   * если функция не агрегат и не приведение).
   */
  private parseCall(parts: string[], nameStart: number): { name: string; type: ColumnType } {
    const fname = parts[parts.length - 1]!.toLowerCase();
    const isSimple = parts.length === 1;
    const isCast = isSimple && fname === "выразить";
    const isAgg = isSimple && AGGREGATES.has(fname);
    const isCount = isSimple && fname === "количество";

    this.eatPunct("(");
    const args: ColumnType[] = [];
    let inner: { name: string; type: ColumnType } | null = null;
    if (this.isPunct("*")) {
      // `КОЛИЧЕСТВО(*)`
      this.pos++;
      inner = { name: "", type: { kind: "primitive", name: "Число" } };
    } else if (!this.isPunct(")")) {
      this.eatKw("различные");
      for (;;) {
        const arg = this.parseExpr();
        args.push(arg.type);
        if (isCast && this.eatKw("как")) {
          // `x КАК Тип` — только у ВЫРАЗИТЬ
          const castType = this.parseCastType();
          this.eatPunct(")");
          return { name: "", type: castType };
        }
        inner = arg;
        if (!this.eatPunct(",")) break;
      }
    }
    this.eatPunct(")");
    if (isCount) return { name: "", type: { kind: "primitive", name: "Число" } };
    if (isAgg && fname === "максимум") return { name: "", type: inner?.type ?? { kind: "dynamic" } };
    if (isAgg && fname === "минимум") return { name: "", type: inner?.type ?? { kind: "dynamic" } };
    if (isAgg && (fname === "сумма" || fname === "среднее")) {
      return { name: "", type: { kind: "primitive", name: "Число" } };
    }
    // `ЕСТЬNULL(x, y)` / `ЕСТЬNULLБЕЗ(x, y)`: `x` без `Null` | `y`.
    if (isSimple && FUNCTIONS_KEEP_ARG.has(fname)) {
      if (args.length >= 2) {
        const x = withoutNull(args[0]!);
        return { name: "", type: unionOf([x, args[1]!]) };
      }
      return { name: "", type: args[0] ?? { kind: "dynamic" } };
    }
    // `ПРЕДСТАВЛЕНИЕ(x)` — всегда строка.
    if (isSimple && fname === "представление") return { name: "", type: { kind: "primitive", name: "Строка" } };
    // Прочие функции (ЕСТЬNULL…, ПРЕДСТАВЛЕНИЕ…) — тип неизвестен.
    void nameStart;
    return { name: parts.join("."), type: { kind: "dynamic" } };
  }

  /** Тип `Псевдоним.Поле` / `Поле` / `ВТ.Поле`. */
  private resolveChain(parts: string[]): { name: string; type: ColumnType } {
    // Имя колонки — только у цепочки `Псевдоним.Поле`; одиночный идентификатор
    // это поле текущего источника (без имени) либо голое имя в выражении.
    const isField = parts.length >= 2;
    return { name: isField ? parts[parts.length - 1]! : "", type: this.typeOfChain(parts) };
  }

  /**
   * Тип цепочки:
   *   `А.Поле`           — поле таблицы по псевдониму `А` (или ВТ);
   *   `А.Поле.Подполе`   — разыменование: подполе/стандартное поле по ссылке;
   *   `ВТ.Поле`          — колонка временной таблицы.
   */
  private typeOfChain(parts: string[]): ColumnType {
    const [first, ...rest] = parts as [string, ...string[]];
    // Голое имя (`СУММА(...)`, звёздочка) — поля нет.
    if (rest.length === 0) return { kind: "dynamic" };
    const key = first.toLowerCase();
    let cols: Map<string, ColumnType> | null = null;

    const temp = this.tempTables.get(key);
    if (temp) {
      cols = temp;
    } else if (this.sourceTables.length === 1) {
      // Список колонок (до `ИЗ`) разобран по единственному источнику: если
      // этого поля нет в таблице под этим псевдонимом — берём из неё.
      const table = this.sourceTables[0]!;
      const fromSource = this.meta.tableColumns(table)?.get(rest[0]!.toLowerCase());
      if (fromSource && fromSource.kind !== "dynamic") cols = this.meta.tableColumns(table);
    }
    if (!cols) {
      // `Источник(…)` (виртуальная таблица регистра) — база до первого `(`.
      const tableRaw = this.aliasToTable.get(key);
      const table = tableRaw?.split("(")[0]?.replace(/[.)]+$/, "").trim();
      // В списке колонок псевдонимы ещё не разобраны — остаётся поиск по
      // таблицам из предпрохода (`А.Поле` указывает на них).
      if (table) {
        cols = this.meta.tableColumns(table);
      } else if (this.inColumnList) {
        for (const t of this.sourceTables) {
          const c = this.meta.tableColumns(t);
          if (c) cols = new Map([...(cols ?? []), ...c]);
        }
      }
    }

    let head: ColumnType;
    if (cols) {
      head = cols.get(rest[0]!.toLowerCase()) ?? { kind: "dynamic" as const };
      // Имя-«строгая» версия (СуммаОстаток) — когда голого имени в ВТ нет.
      if (head.kind === "dynamic") {
        const strict = cols.get((rest[0]! + "Остаток").toLowerCase());
        if (strict) head = { kind: "union", members: [strict, { kind: "dynamic" }] };
      }
    } else if (rest.length === 1) {
      // Колонки текущего источника неизвестны (`*`, ВТ из ОБЪЕДИНЕНИЯ):
      // ищем единственное совпадение поля по псевдонимам этого запроса.
      head = this.uniqueColumn(rest[0]!);
    } else {
      return { kind: "dynamic" };
    }
    return this.deref(head, rest.slice(1));
  }

  /** Поле `name` ровно в одном источнике запроса (для `SELECT *`-контекстов). */
  private uniqueColumn(name: string): ColumnType {
    const key = name.toLowerCase();
    let found: ColumnType | null = null;
    for (const table of this.aliasToTable.values()) {
      const base = table.split("(")[0]!.trim();
      const cols = this.meta.tableColumns(base);
      const t = cols?.get(key);
      if (!t) continue;
      if (found) return { kind: "dynamic" };
      found = t;
    }
    return found ?? { kind: "dynamic" };
  }

  /** Разрешить `Подполе` (и далее) в типе `base`; ссылки — через `refColumns`. */
  private deref(base: ColumnType, rest: string[]): ColumnType {
    let current = base;
    for (const step of rest) {
      const next = this.derefOne(current, step);
      if (!next) return { kind: "dynamic" };
      current = next;
    }
    return current;
  }

  private derefOne(base: ColumnType, field: string): ColumnType | null {
    if (base.kind === "union") {
      const members = base.members.map((m) => this.derefOne(m, field) ?? { kind: "dynamic" as const });
      return { kind: "union", members };
    }
    if (base.kind !== "ref") return null;
    // Поле табличной части ссылки (`Ордер.Ссылка.Статус`): поиск в полях владельца.
    const owner = base.ref.split(".").slice(0, 2).join(".");
    const fromOwner = this.meta.tableColumns(owner)?.get(field.toLowerCase());
    if (fromOwner && fromOwner.kind !== "dynamic") return fromOwner;
    const cols = this.meta.refColumns?.(base.ref);
    return cols?.get(field.toLowerCase()) ?? fromOwner ?? null;
  }

  private parseCastType(): ColumnType {
    const name = this.cur().text.toLowerCase();
    this.pos++;
    if (this.isPunct("(")) {
      let depth = 0;
      do {
        if (this.isPunct("(")) depth++;
        else if (this.isPunct(")")) depth--;
        this.pos++;
      } while (depth > 0 && this.cur().kind !== "eof");
    }
    switch (name) {
      case "строка":
        return { kind: "primitive", name: "Строка" };
      case "число":
        return { kind: "primitive", name: "Число" };
      case "булево":
        return { kind: "primitive", name: "Булево" };
      case "дата":
        return { kind: "primitive", name: "Дата" };
      default:
        return { kind: "dynamic" };
    }
  }

  private skipUntil(words: string[]): void {
    while (this.cur().kind !== "eof") {
      if (this.cur().kind === "keyword" && words.includes(this.cur().key)) return;
      this.pos++;
    }
  }

  /** Пропустить токены до ключевого слова (не трогая его) на верхнем уровне. */
  /**
   * Пропустить выражение до ключевого слова на «своём» уровне: вложенные
   * скобки и `ВЫБОР…КОНЕЦ` внутри — часть выражения, не терминатор.
   */
  private skipUntilKeyword(words: string[]): void {
    let depth = 0;
    let cases = 0;
    for (;;) {
      const tok: Tok | undefined = this.toks[this.pos];
      if (tok === undefined || tok.kind === "eof") return;
      if (tok.kind === "punct" && tok.text === "(") depth++;
      else if (tok.kind === "punct" && tok.text === ")") {
        if (depth === 0) return;
        depth--;
      }
      if (tok.kind === "keyword") {
        if (tok.key === "выбор") cases++;
        else if (tok.key === "конец" && cases > 0) cases--;
        else if (depth === 0 && cases === 0 && words.includes(tok.key)) return;
      }
      this.pos++;
    }
  }

  /**
   * `ВЫБОР КОГДА <усл> ТОГДА <выр> [КОГДА …] [ИНАЧЕ <выр>] КОНЕЦ`:
   * тип — объединение типов всех ветвей (и `Null`, если нет `ИНАЧЕ`).
   */
  private parseCase(): { name: string; type: ColumnType } {
    this.eatKw("выбор");
    this.caseDepth++;
    const types: ColumnType[] = [];
    let hasElse = false;
    try {
    while (this.cur().kind !== "eof") {
      if (this.eatKw("когда")) {
        // Условие — произвольное выражение; `ТОГДА` замыкает его.
        this.skipUntilKeyword(["тогда"]);
        // Если терминатор не найден (битая ветка) — не крутимся бесконечно.
        if (!this.eatKw("тогда")) break;
        types.push(this.parseExpr().type);
        continue;
      }
      if (this.eatKw("иначе")) {
        hasElse = true;
        types.push(this.parseExpr().type);
        continue;
      }
      if (this.eatKw("конец")) break;
      this.pos++;
    }
    } finally {
      this.caseDepth--;
    }
    if (!hasElse) types.push({ kind: "primitive", name: "Null" });
    return { name: "", type: unionOf(types) };
  }

  /** `ССЫЛКА Справочник.X.Значение` — литерал ссылки. */
  private parseRefLiteral(): { name: string; type: ColumnType } {
    this.pos++; // ссылка
    const parts: string[] = [];
    while (this.cur().kind !== "eof" && !this.isPunct(",") && !this.isKw("как")) {
      if (this.isPunct(".")) {
        this.pos++;
        continue;
      }
      parts.push(this.cur().text);
      this.pos++;
    }
    return this.refTypeOfPath(parts);
  }

  /** `ЗНАЧЕНИЕ(Справочник.X.ПустаяСсылка)` / `ЗНАЧЕНИЕ(Перечисление.X.Y)`. */
  private parseMetadataValue(): { name: string; type: ColumnType } {
    this.pos++; // значение
    this.eatPunct("(");
    const parts: string[] = [];
    while (this.cur().kind !== "eof" && !this.isPunct(")")) {
      if (this.isPunct(".")) {
        this.pos++;
        continue;
      }
      parts.push(this.cur().text);
      this.pos++;
    }
    this.eatPunct(")");
    const ref = this.refTypeOfPath(parts);
    return { name: "", type: ref.type };
  }


  /** `Справочник.Номенклатура.ПустаяСсылка` → `СправочникСсылка.Номенклатура`. */
  private refTypeOfPath(parts: string[]): { name: string; type: ColumnType } {
    // `Перечисления` (имя платформенной привязки) и `Перечисление` (как в
    // `ЗНАЧЕНИЕ`) — один и тот же тип значения перечисления.
    const kind = parts[0]?.toLowerCase();
    const name = parts[1];
    if (!name) return { name: "", type: { kind: "dynamic" } };
    const prefix =
      kind === "справочник"
        ? "СправочникСсылка"
        : kind === "документ"
          ? "ДокументСсылка"
          : kind === "перечисление" || kind === "перечисления"
            ? "ПеречислениеСсылка"
            : kind === "планвидовхарактеристик"
              ? "ПланВидовХарактеристикСсылка"
              : kind === "планобмена"
                ? "ПланОбменаСсылка"
                : kind === "плансчетов"
                  ? "ПланСчетовСсылка"
                  : null;
    return prefix
      ? { name: "", type: { kind: "ref", ref: canonicalRef(`${prefix}.${name}`) } }
      : { name: "", type: { kind: "dynamic" } };
  }

  private skipToSemicolon(): void {
    while (this.cur().kind !== "eof" && !this.isPunct(";")) this.pos++;
  }
}

/** Разобрать текст запроса 1С и вернуть колонки результата. */
export function parseQuery(text: string, meta: MetadataModel): ParsedQuery {
  const clean = stripQueryDecorations(text);
  const toks = lex(clean);
  const aliases = collectAliases(toks);
  const p = new QueryParser(toks, meta, new Map(), aliases);
  return p.parse();
}

/**
 * Предпроход: собирает `Источник КАК Псевдоним` из всех секций `ИЗ`/`СОЕДИНЕНИЕ`.
 * Нужен, потому что список `ВЫБРАТЬ` идёт раньше `ИЗ`, а типы колонок зависят
 * от псевдонимов.
 */
function collectAliases(toks: Tok[]): Map<string, string> {
  // `ИЗ &Параметр КАК П` — параметр-таблица: псевдоним → `&Параметр`.
  const aliases = new Map<string, string>();
  for (let i = 0; i < toks.length - 3; i++) {
    const t = toks[i]!;
    if (t.kind !== "keyword" || t.key !== "из") continue;
    const p = toks[i + 1]!;
    if (p.kind !== "param") continue;
    const k = toks[i + 2]!;
    if (k.kind === "keyword" && k.key === "как" && toks[i + 3]?.kind === "ident") {
      aliases.set(toks[i + 3]!.text.toLowerCase(), p.text);
    }
  }
  return collectAliasesInner(toks, aliases);
}

function collectAliasesInner(toks: Tok[], aliases: Map<string, string>): Map<string, string> {
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.kind !== "keyword" || t.key !== "из") continue;
    let j = i + 1;
    // Возможные несколько источников через `СОЕДИНЕНИЕ … ИЗ`/`ПО`
    while (j < toks.length) {
      const start = j;
      const parts: string[] = [];
      while (toks[j] && (toks[j]!.kind === "ident" || toks[j]!.kind === "keyword")) {
        parts.push(toks[j]!.text);
        j++;
        if (toks[j]?.kind === "punct" && toks[j]!.text === ".") {
          j++;
          continue;
        }
        break;
      }
      if (parts.length === 0) break;
      const table = parts.join(".");
      let alias = parts[parts.length - 1]!;
      if (toks[j]?.kind === "keyword" && toks[j]!.key === "как" && toks[j + 1]) {
        alias = toks[j + 1]!.text;
        j += 2;
      }
      aliases.set(alias.toLowerCase(), table);
      // Пропускаем остаток секции до `где/сгруппировать/...` или следующего источника
      if (toks[j]?.kind === "keyword" && toks[j]!.key === "соединение") {
        const prev = toks[j - 1];
        if (!(prev?.kind === "keyword" && ["внутреннее", "левое", "правое", "полное"].includes(prev.key))) {
          j++;
        }
        continue;
      }
      // `ВНУТРЕННЕЕ СОЕДИНЕНИЕ` приходит сюда после ИЗ
      if (toks[j]?.kind === "keyword" && ["внутреннее", "левое", "правое", "полное"].includes(toks[j]!.key)) {
        // Следующий токен — СОЕДИНЕНИЕ, затем источник
        j += 2;
        continue;
      }
      break;
    }
  }
  // Второй проход: источники после `СОЕДИНЕНИЕ` без `ИЗ`
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.kind === "keyword" && t.key === "соединение") {
      let j = i + 1;
      const parts: string[] = [];
      while (toks[j] && (toks[j]!.kind === "ident" || toks[j]!.kind === "keyword")) {
        parts.push(toks[j]!.text);
        j++;
        if (toks[j]?.kind === "punct" && toks[j]!.text === ".") {
          j++;
          continue;
        }
        break;
      }
      if (parts.length === 0) continue;
      const table = parts.join(".");
      let alias = parts[parts.length - 1]!;
      if (toks[j]?.kind === "keyword" && toks[j]!.key === "как" && toks[j + 1]) {
        alias = toks[j + 1]!.text;
      }
      aliases.set(alias.toLowerCase(), table);
    }
  }
  return aliases;
}

/**
 * Убирает обёртку строкового литерала и `|`-разметку многострочного литерала 1С.
 */
/**
 * Разобрать пакет запросов по всем секциям: для `ПОМЕСТИТЬ` — типы временных
 * таблиц по имени, для запросов без `ПОМЕСТИТЬ` — колонки результата.
 * `into` возвращает типы временных таблиц, объявленных в пакете.
 */
export function parseBatch(text: string, meta: MetadataModel): ParsedQuery & {
  intoTables: Map<string, ResultColumn[]>;
} {
  const clean = stripQueryDecorations(text);
  const toks = lex(clean);
  const aliases = collectAliases(toks);
  const tempTypes = new Map<string, ResultColumn[]>();
  const tempForParser = new Map<string, Map<string, ColumnType>>();
  const model: MetadataModel = {
    tableColumns: (t) => meta.tableColumns(t),
    refColumns: (r) => meta.refColumns?.(r) ?? null,
  };
  const p = new QueryParser(toks, model, tempForParser, aliases);
  const result = p.parse();
  // Переводим временные таблицы обратно в список колонок.
  for (const [name, cols] of tempForParser) {
    tempTypes.set(name, [...cols].map(([n, type]) => ({ name: n, type })));
  }
  return {
    columns: result.columns,
    sources: result.sources,
    into: result.into,
    errors: result.errors,
    intoTables: tempTypes,
  };
}

/**
 * Тип колонок запроса в форме, пригодной для аннотации `.tsl`:
 * `СправочникСсылка.X` при выводе через декларации записывается как
 * `XСсылка`, `ПеречислениеСсылка.X` — как `XЗначение` (так их обычные поля
 * реквизитов можно использовать и в коде).
 */
export function columnTypeToSource(t: ColumnType): string {
  switch (t.kind) {
    case "primitive":
      return t.name;
    case "dynamic":
      return "Любой";
    case "union":
      return t.members.map(columnTypeToSource).join(" | ");
    case "ref": {
      const m = /^(СправочникСсылка|ДокументСсылка|ПеречислениеСсылка)\.(.+)$/.exec(t.ref);
      if (m) {
        const suffix = m[1] === "ПеречислениеСсылка" ? "Значение" : "Ссылка";
        return `${m[2]}${suffix}`;
      }
      // Приведение к регистру исходного имени — по декларациям конвейера.
      return t.ref;
    }
  }
}

/** Готовая декларация `Тип <Имя> = ТекстЗапроса<Структура<…>>;` для колонок. */
export function renderQueryTypeAlias(name: string, columns: ResultColumn[]): string {
  const fields = columns.map((c) => `\t${c.name}: ${columnTypeToSource(c.type)}`).join(",\n");
  return `Тип ${name} = ТекстЗапроса<Структура<{\n${fields}\n}>>;`;
}

export function stripQueryDecorations(text: string): string {
  let t = text.trim();
  // Текст уже пришёл нарезанным (литерал → строка): снимаем `|`-разметку
  // многострочного литерала. `""` НЕ трогаем — лексер сам понимает
  // экранированные кавычки, а массовая замена ломала пустые строки (`""` → `"`).
  const wasStringLiteral = t.startsWith('"');
  if (wasStringLiteral) {
    t = t.slice(1);
    if (t.endsWith('"')) t = t.slice(0, -1);
  }
  t = t.replace(/\r/g, "");
  t = t
    .split("\n")
    .map((line) => line.replace(/^\s*\|/, ""))
    .join("\n");
  // Внутри литерала `""` — экранированная кавычка: раскэшируем, только когда
  // остальная часть строки — готовый текст запроса, исключая пустые литералы.
  return t;
}

/** Слияние колонок двух ветвей `ОБЪЕДИНИТЬ`: по имени, типы — объединение. */
function mergeUnionColumns(a: ResultColumn[], b: ResultColumn[]): ResultColumn[] {
  const out = a.map((c) => ({ name: c.name, type: c.type }));
  for (const c of b) {
    const i = out.findIndex((x) => x.name.toLowerCase() === c.name.toLowerCase());
    if (i < 0) out.push({ name: c.name, type: c.type });
    else out[i] = { name: out[i]!.name, type: unionOf([out[i]!.type, c.type]) };
  }
  return out;
}

/** Слияние карт колонок временной таблицы при `ОБЪЕДИНИТЬ`. */
function mergeUnion(a: Map<string, ColumnType>, b: Map<string, ColumnType>): Map<string, ColumnType> {
  const out = new Map(a);
  for (const [k, t] of b) out.set(k, out.has(k) ? unionOf([out.get(k)!, t]) : t);
  return out;
}
