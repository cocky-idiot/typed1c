// Recursive descent parser for Typed BSL (.tsl), following spec v3 §3.

import type * as A from "../ast/nodes.js";
import type { Position, Span } from "../ast/span.js";
import { DiagnosticBag } from "../diagnostics.js";
import type { Token } from "../lexer/token.js";
import { lex } from "../lexer/lexer.js";

export interface ParseResult {
  file: A.SourceFile;
  diagnostics: DiagnosticBag;
}

class Parser {
  private pos = 0;

  /**
   * While parsing a 1C default parameter value, the first `=` is the default
   * separator, so comparisons must not consume it.
   */
  private suppressComparison = false;

  constructor(
    private readonly tokens: Token[],
    private readonly file: string,
    private readonly diagnostics: DiagnosticBag,
    /** Исходник — для дословного сохранения директив и комментариев. */
    private readonly source = "",
  ) {
    for (const t of tokens) {
      if (t.type !== "comment") continue;
      const line = t.span.start.line;
      if (!this.commentsByLine.has(line)) this.commentsByLine.set(line, []);
      this.commentsByLine.get(line)!.push({ text: t.lexeme, span: t.span });
    }
  }

  /** Комментарии между директивой/заголовком и сигнатурой метода. */
  private headerLines: string[] = [];

  /** Начало текущего элемента модуля (мимо Punct `#`/`&`). */
  private punctStart: Position | null = null;

  /** Последний разобранный список аргументов: пробел после запятой. */
  private spaceAfterComma = true;

  /** Пробелы после запятых — по позициям (см. `commaSpaces` в AST). */
  private commaSpaces: boolean[] = [];

  /** «Свои» строки-комментарии по строке (для `ownLines`). */
  private readonly ownLines = new Map<number, string[]>();


  /** Строка `КонецПроцедуры`/`КонецФункции` текущего метода (для RawLine). */
  private methodEnd: number | null = null;


  /** RawLine, уже вставленные в конкретное тело (защита от дублей). */
  private readonly usedRaw = new Set<number>();

  /** Строки, занятые узлами (защита пустых тел от чужих строк). */
  private consumedRaw = new Set<number>();

  /** Все строки-кандидаты (пустые/комментарии) метода — до распределения. */
  private methodRaw: A.RawLine[] = [];


  /**
   * Комментарии в диапазоне `(from, to)` (исключая границы, где стоят токены
   * `from` и `to`) — дословно, в порядке строк. Например, комментарий после
   * `Функция Имя() Экспорт` и до конца строки заголовка.
   */
  private spacingComments(from: number, to: number): void {
    for (let n = from + 1; n < to; n++) {
      for (const c of this.commentsByLine.get(n) ?? []) {
        // Хвостовые комментарии строк заголовка относятся к узлам, не сюда.
        if (c.span.start.column === 1) this.headerLines.push(c.text);
      }
    }
  }

  /** Токены-комментарии по строкам (1-based) — для дословного сохранения. */
  private readonly commentsByLine = new Map<number, { text: string; span: Span }[]>();

  private skipComments(): void {
    while (this.cur().type === "comment") this.pos++;
  }

  // ===== token helpers =====

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)]!;
  }

  private atEof(): boolean {
    return this.peek().type === "eof";
  }

  /**
   * Конец документа по значимым токенам: хвостовые комментарии после
   * последнего объявления — тоже «конец» (иначе парсер пытается разобрать
   * их как оператор и теряет те последние слова комментария).
   */
  private atEnd(): boolean {
    return this.sig().type === "eof";
  }

  private cur(): Token {
    return this.peek();
  }

  /** Следующий значимый токен (комментарии пропускаются; без потребления). */
  private sig(offset = 0): Token {
    let k = this.pos;
    // Первый токен после `КонецПроцедуры` может быть комментарием — пропускаем.
    let seen = 0;
    for (;;) {
      const t = this.tokens[k];
      if (t === undefined) return this.tokens[this.tokens.length - 1]!;
      if (t.type !== "comment") {
        if (seen === offset) return t;
        seen++;
      }
      k++;
    }
  }

  private isKeyword(word: string): boolean {
    const t = this.cur();
    return t.type === "keyword" && t.key === word.toLowerCase();
  }

  private eatKeyword(word: string): boolean {
    if (this.isKeyword(word)) {
      this.pos++;
      return true;
    }
    return false;
  }

  private expectKeyword(word: string): Token {
    const t = this.cur();
    if (!this.eatKeyword(word)) {
      this.fail(t, `Ожидалось ключевое слово "${word}"`);
    }
    return t;
  }

  private isPunct(text: string): boolean {
    const t = this.cur();
    return t.type === "punct" && t.lexeme === text;
  }

  /** Structural punctuation that lexes as an operator (`|`, `?`, `<`, `>`). */
  private isToken(text: string): boolean {
    const t = this.cur();
    return t.lexeme === text && (t.type === "punct" || t.type === "operator");
  }

  private eatToken(text: string): boolean {
    if (this.isToken(text)) {
      this.pos++;
      return true;
    }
    return false;
  }

  private eatPunct(text: string): boolean {
    if (this.isPunct(text)) {
      this.pos++;
      return true;
    }
    return false;
  }

  private expectPunct(text: string): Token {
    const t = this.cur();
    if (!this.eatPunct(text)) this.fail(t, `Ожидался символ "${text}"`);
    return t;
  }

  private isOperator(text: string): boolean {
    const t = this.cur();
    return t.type === "operator" && t.lexeme === text;
  }

  private eatOperator(text: string): boolean {
    if (this.isOperator(text)) {
      this.pos++;
      return true;
    }
    return false;
  }

  private expectOperator(text: string): Token {
    const t = this.cur();
    if (!this.eatOperator(text)) this.fail(t, `Ожидался оператор "${text}"`);
    return t;
  }

  private expectIdent(): Token {
    const t = this.cur();
    // In expression/parameter positions, type keyword names (`Тип`, `Строка`,
    // ...) may serve as ordinary identifiers (e.g. a parameter named `Тип`).
    if (t.type !== "ident" && !this.isTypeKeywordAsIdent()) this.fail(t, "Ожидался идентификатор");
    this.pos++;
    return t;
  }

  private fail(t: Token, message: string): never {
    // BOM перед первой лексемой — часть файла, а не синтаксическая ошибка.
    if (t.type === "eof" && this.pos === 0) {
      this.pos++;
      const next = this.cur();
      if (next.type !== "eof") return this.fail(next, message);
      return this.abort({ file: this.file, start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: 1, offset: 0 } }, message);
    }
    this.abort(t.span, message);
  }

  private abort(span: Span, message: string): never {
    this.diagnostics.error(span, message, "E2001");
    throw new ParseAbort();
  }

  private startOf(t: Token): Span {
    return t.span;
  }

  private joinSpan(from: Span, to: Span): Span {
    return { file: this.file, start: from.start, end: to.end };
  }

  // ===== module =====

  parseModule(): A.SourceFile {
    const startTok = this.cur();
    const items: A.ModuleItem[] = [];
    // Progress guard: every loop iteration must consume at least one token,
    // otherwise error recovery would spin forever on malformed input.
    let lastPos = -1;
    while (!this.atEnd()) {
      if (this.pos === lastPos) this.pos++;
      lastPos = this.pos;
      if (this.atEnd()) break;
      try {
        items.push(this.parseModuleItem());
      } catch (e) {
        if (e instanceof ParseAbort) {
          this.recoverToModuleBoundary();
        } else {
          throw e;
        }
      }
    }
    this.attachComments(items);
    this.insertBodyLines(items);
    this.attachTrailingInBodies(items);
    this.attachDirectives(items);
    const end = this.cur().span;
    return {
      kind: "SourceFile",
      file: this.file,
      items,
      span: this.joinSpan(this.startOf(startTok), end),
    };
  }

  /**
   * Дословное сохранение комментариев и пустых строк.
   *
   * Каждая строка `.bsl` «принадлежит» ровно одному месту:
   *  * строка со значимым токеном и хвостовым комментарием → `trailingComments`
   *    узла, начинающегося на этой строке (печатается после него);
   *  * между директивой `&…`/`#Область`/`#Если` и заголовком метода →
   *    `leadingComments`/`headerLines` метода (печатаются между директивой
   *    и заголовком);
   *  * строка-комментарий `// …` → `RawLine` (тела) или `leadingLines`/
   *    `trailingLines` (уровень модуля);
   *  * пустая строка → `trailingLines`/`leadingLines`/`RawLine`.
   */
  private attachComments(items: A.ModuleItem[]): void {
    if (items.length === 0) return;
    const lines = this.source.split(/\r?\n/);
    const significant = new Set<number>();
    for (const t of this.tokens) {
      if (t.type !== "eof" && t.type !== "comment") significant.add(t.span.start.line);
    }
    const spanAt = (n: number): Span => ({
      file: this.file,
      start: { line: n, column: 1, offset: 0 },
      end: { line: n, column: 1, offset: 0 },
    });
    const isMethod = (it: A.ModuleItem): it is A.FunctionDecl | A.ProcedureDecl =>
      it.kind === "FunctionDecl" || it.kind === "ProcedureDecl";

    // 1. Хвостовые комментарии — узлу, который начинается на этой строке;
    //    после заголовка метода — `ownLines`.
    const rawLines: number[] = [];
    for (const [line, comments] of this.commentsByLine) {
      const onLine = items.filter((it) => it.span.start.line === line && it.kind !== "RawLine");
      const header = onLine.find(isMethod);
      const headerEnd = header ? (lines[header.span.start.line - 1] ?? "").length + 1 : Number.MAX_SAFE_INTEGER;
      const trailing = comments.filter((c) => c.span.start.column > 1);
      if (trailing.length > 0 && header && trailing.every((c) => c.span.start.column > headerEnd)) {
        header.ownLines = [...(header.ownLines ?? []), ...trailing.map((c) => c.text)];
      } else if (trailing.length > 0) {
        let target: A.ModuleItem | null = null;
        for (const it of onLine) if (target === null || target.span.end.column < it.span.end.column) target = it;
        if (target && !(target.kind === "Directive" && !target.text.trimStart().startsWith("&"))) {
          const node = target as A.Node;
          node.trailingComments = [...(node.trailingComments ?? []), ...trailing.map((c) => c.text)];
        }
      }
      // Строка-комментарий, не занятая оператором, — отдельный `RawLine`.
      if (!header && !significant.has(line) && comments.some((c) => c.span.start.column === 1)) {
        rawLines.push(line);
      }
    }
    // 2. Пустые строки.
    for (let n = 1; n <= lines.length; n++) {
      if (!significant.has(n) && !this.commentsByLine.has(n)) rawLines.push(n);
    }
    rawLines.sort((a, b) => a - b);
    let raw: A.RawLine[] = rawLines.map((n) => ({
      kind: "RawLine" as const,
      text: (lines[n - 1] ?? "").replace(/^\uFEFF/, ""),
      span: spanAt(n),
    }));
    if (raw.length === 0) return;

    // 3. Раскладка: строка `RawLine` идёт после элемента с такой же строкой
    //    (хвост метода), иначе перед первым элементом, который ниже неё.
    // Строки каждой строки-разделителя (RawLine) идут в `trailingLines`/
    // `leadingLines` — их отступ печатает эмиттер, поэтому храним без него.
    raw = raw.map((r) => ({ ...r, text: r.text.replace(/^[ \t]+/, "") }));
    let prev: A.ModuleItem | null = null;
    let headTarget: A.Node | null = null;
    const headLines: string[] = [];
    const merged: A.ModuleItem[] = [];
    let k = 0;
    for (let qi = 0; qi < items.length; qi++) {
      const it = items[qi]!;
      const gaps: string[] = [];
      while (k < raw.length && raw[k]!.span.start.line < it.span.start.line) gaps.push(raw[k++]!.text);
      if (prev === null && gaps.length > 0) {
        headTarget = it as A.Node;
        headLines.push(...gaps);
      } else if (gaps.length > 0 && prev) {
        (prev as A.Node).trailingLines = [...((prev as A.Node).trailingLines ?? []), ...gaps];
      }
      merged.push(it);
      prev = it;
    }
    const tail: string[] = [];
    while (k < raw.length) tail.push(raw[k++]!.text);
    if (tail.length > 0 && prev) (prev as A.Node).trailingLines = [...((prev as A.Node).trailingLines ?? []), ...tail];
    if (headTarget) headTarget.leadingLines = [...(headTarget.leadingLines ?? []), ...headLines];
    items.length = 0;
    items.push(...merged);
  }

  /**
   * Строки без значимых токенов (пустые, комментарии на своей строке) —
   * в телах методов и блоках, как `RawLine` перед следующим оператором
   * блока (или последней строкой блока `endLine`, если таких операторов нет).
   * Хвостовой комментарий (`X = 1; // …`) привязывается к оператору.
   */
  private insertBodyLines(items: A.ModuleItem[]): void {
    const lines = this.source.split(/\r?\n/);
    const significant = new Set<number>();
    for (const t of this.tokens) {
      if (t.type !== "eof" && t.type !== "comment") significant.add(t.span.start.line);
    }
    const raws = new Map<number, A.RawLine>();
    for (let n = 1; n <= lines.length; n++) {
      const span = { file: this.file, start: { line: n, column: 1, offset: 0 }, end: { line: n, column: 1, offset: 0 } };
      if (!significant.has(n)) {
        // Строка комментария на своей строке — как есть.
        const text = (lines[n - 1] ?? "").replace(/^\uFEFF/, "");
        raws.set(n, { kind: "RawLine", text, span });
      } else if ((this.commentsByLine.get(n) ?? []).some((c) => c.span.start.column === 1)) {
        // Значимая строка с комментарием в начале — `RawLine`-комментарий
        // (печатается перед строкой оператора, с отступом блока).
        raws.set(n, { kind: "RawLine", text: (lines[n - 1] ?? "").replace(/^\uFEFF/, ""), span });
      }
    }
    if (raws.size === 0) return;
    const consumed = new Set<number>();

    // 1. Хвостовые комментарии уже разложены в `attachComments`; здесь
    //    только учёт занятых строк для пустых тел блоков.
    this.consumedRaw = consumed;

    // 2. RawLine в телах.
    const insert = (body: A.Statement[], endLine: number, owns: Set<number>): A.Statement[] => {
      // Пустое тело блока (`Попытка` только с комментарием) — RawLine
      // добавляются в него, они печатаются с отступом блока.
      if (body.length === 0) {
        if (raws.size === 0) return body;
        const out: A.Statement[] = [];
        for (const raw of raws.values()) {
          if (this.usedRaw.has(raw.span.start.line)) continue;
          if (this.consumedRaw.has(raw.span.start.line)) continue;
          if (raw.span.start.line < endLine || raw.span.start.line > (this.methodEnd ?? Infinity)) continue;
          out.push(raw);
          this.usedRaw.add(raw.span.start.line);
        }
        return out;
      }
      for (const stmt of body) consumed.add(stmt.span.end.line);
      const snapshot = body.map((stmt) => ({ stmt, line: stmt.span.start.line }));

      // Точка вставки RawLine: строчный RawLine — перед оператором строки;
      // хвост строки, на которой кончается вложенный блок (`КонецЕсли;`),
      // относится к концу блока — его вставляет внешний уровень.
      const whereRaw = (raw: A.RawLine): number =>
        significant.has(raw.span.start.line) ? raw.span.start.line + 0.5 : raw.span.start.line;
      const wants = (raw: A.RawLine, line: number): boolean => {
        if (consumed.has(raw.span.start.line) || this.usedRaw.has(raw.span.start.line)) return false;
        if (raw.span.start.line < endLine - 0.25) return false;
        if (whereRaw(raw) < line) return true;
        if (significant.has(raw.span.start.line) && owns.has(raw.span.start.line)) return true;
        return false;
      };

      // Глубину вложенных блоков (для хвостов) — до вставки.
      for (const { stmt } of snapshot) {
        if (stmt.kind !== "RawLine") this.hoistChildLines(stmt, insert);
      }
      const counts = new Map<number, number>();
      for (const { line } of snapshot) counts.set(line, (counts.get(line) ?? 0) + 1);
      const seen = new Map<number, number>();
      const out: A.Statement[] = [];
      for (const { stmt, line } of snapshot) {
        const occurrence = seen.get(line) ?? 0;
        seen.set(line, occurrence + 1);
        const isLastOnLine = counts.get(line)! - 1 === occurrence;
        if (!isLastOnLine) {
          out.push(stmt);
          continue;
        }
        const before = [...raws.values()]
          .filter((raw) => wants(raw, line))
          .sort((a, b) => a.span.start.line - b.span.start.line);
        for (const raw of before) this.usedRaw.add(raw.span.start.line);
        out.push(...before, stmt);
      }
      return out;
    };

    for (const item of items) {
      this.methodEnd = item.kind === "FunctionDecl" || item.kind === "ProcedureDecl" ? item.span.end.line : null;
      this.methodRaw = item.kind === "FunctionDecl" || item.kind === "ProcedureDecl"
        ? [...raws.values()].filter((r) => r.span.start.line > item.span.start.line && r.span.start.line < item.span.end.line)
        : [];
      this.hoistBodyLines(item, insert);
      if (item.kind === "FunctionDecl" || item.kind === "ProcedureDecl") {
        // Строка-пустышка перед `КонецПроцедуры` (между последним оператором
        // и концом) — дословно последней строкой тела.
        const endLine = item.span.end.line;
        let lastEnd = item.span.start.line;
        const bodyEnd = (body: A.Statement[]): void => {
          for (const s of body) {
            if (s.kind === "RawLine") continue;
            lastEnd = Math.max(lastEnd, s.span.end.line);
            if (s.kind === "IfStatement") {
              for (const br of s.branches) bodyEnd(br.body);
              if (s.elseBody) bodyEnd(s.elseBody);
            } else if ("body" in s && Array.isArray((s as { body: A.Statement[] }).body)) {
              bodyEnd((s as { body: A.Statement[] }).body);
            } else if (s.kind === "TryStatement") {
              bodyEnd(s.tryBody);
              bodyEnd(s.catchBody);
            }
          }
        };
        bodyEnd(item.body);
        const trailing = this.methodRaw.filter(
          (r) =>
            !this.usedRaw.has(r.span.start.line) &&
            !consumed.has(r.span.start.line) &&
            r.span.start.line > lastEnd &&
            r.span.start.line < endLine,
        );
        for (const r of trailing) this.usedRaw.add(r.span.start.line);
        item.body = [...item.body, ...trailing];

      }
      if (item.kind === "FunctionDecl" || item.kind === "ProcedureDecl") {
        // Хвост метода: хвостовые строки после последнего оператора блоков
        // (`КонецЕсли;` с пробелами) дописываем в конец внешнего тела.
        const tail = [...raws.values()]
          .filter((raw) => !consumed.has(raw.span.start.line) && !this.usedRaw.has(raw.span.start.line))
          .filter((raw) => raw.span.start.line > item.span.start.line && raw.span.start.line <= item.span.end.line)
          .sort((a, b) => a.span.start.line - b.span.start.line);
        void tail;
      }
    }
  }

  /** Рекурсивный обход тел: `body` заменяется с вставленными RawLine. */
  /** Заполняет хвостовые комментарии узлов строк (после `insertBodyLines`). */
  private attachTrailingInBodies(items: A.ModuleItem[]): void {
    const byLine = this.commentsByLine;
    const visit = (node: A.Node): void => {
      const trailing = (byLine.get(node.span.start.line) ?? []).filter((c) => c.span.start.column > 1);
      if (trailing.length > 0 && node.kind !== "Directive") {
        node.trailingComments = [...(node.trailingComments ?? []), ...trailing.map((c) => c.text)];
      }
      // Тела блоков — только через явные поля (без повторного обхода).
      if (node.kind === "IfStatement") {
        for (const br of node.branches) for (const s of br.body) visit(s);
        if (node.elseBody) for (const s of node.elseBody) visit(s);
        return;
      }
      if (node.kind === "TryStatement") {
        for (const s of node.tryBody) visit(s);
        for (const s of node.catchBody) visit(s);
        return;
      }
      if (node.kind === "FunctionDecl" || node.kind === "ProcedureDecl") {
        for (const s of node.body) visit(s);
        return;
      }
      if ("body" in node && Array.isArray((node as { body?: unknown }).body)) {
        for (const s of (node as { body: A.Statement[] }).body) visit(s);
      }
    };
    for (const it of items) visit(it as A.Node);
  }
  private hoistBodyLines(
    node: A.Node,
    insert: (body: A.Statement[], endLine: number, owns: Set<number>) => A.Statement[],
  ): void {
    if (node.kind === "FunctionDecl" || node.kind === "ProcedureDecl") {
      node.body = insert(node.body, node.span.start.line, new Set());
      return;
    }
    this.hoistChildLines(node, insert);
  }

  private childLists(node: A.Node): A.Node[][] {
    const out: A.Node[][] = [];
    for (const [key, value] of Object.entries(node as unknown as Record<string, unknown>)) {
      if (key === "span" || key === "branches") continue;
      if (Array.isArray(value) && value.some((v) => v && typeof (v as { kind?: unknown }).kind === "string")) {
        out.push(value as A.Node[]);
      }
    }
    return out;
  }

  /**
   * `IfStatement`: `branches[].body` + `elseBody`; прочие блоки — прямой `body`.
   * Каждому телу передаётся множество строк, на которых кончаются его
   * собственные (вложенные) узлы — для хвостовых RawLine после `КонецЕсли;`.
   */
  private hoistChildLines(
    node: A.Node,
    insert: (body: A.Statement[], endLine: number, owns: Set<number>) => A.Statement[],
  ): void {
    const owns = (body: A.Statement[]): Set<number> => {
      const set = new Set<number>();
      const walk = (x: unknown): void => {
        if (!x || typeof x !== "object") return;
        const rec = x as Record<string, unknown>;
        if (typeof rec.kind === "string") {
          set.add((x as A.Node).span.end.line);
          for (const [k, v] of Object.entries(rec)) {
            if (k === "span" || k === "trailingComments") continue;
            if (Array.isArray(v)) for (const y of v) walk(y);
            else if (v && typeof v === "object") walk(v);
          }
        }
      };
      for (const s of body) walk(s);
      return set;
    };
    if (node.kind === "IfStatement") {
      for (const branch of node.branches) branch.body = insert(branch.body, branch.span.start.line, owns(branch.body));
      if (node.elseBody) node.elseBody = insert(node.elseBody, node.span.start.line, owns(node.elseBody));
    }
    const rec = node as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(rec)) {
      if (key === "span" || key === "elseBody") continue;
      // Тело блока — всегда `body` (объявление метода тоже через него).
      if (key === "body" && Array.isArray(value)) {
        rec[key] = insert(value as A.Statement[], node.span.start.line, owns(value as A.Statement[]));
        continue;
      }
      // Во внутренние выражения (`Для каждого … Из expr`) не спускаемся:
      // стрелочные функции/лямбды не содержат блоков с RawLine.
      if (Array.isArray(value) && value.some((v) => v && typeof (v as { kind?: unknown }).kind === "string")) {
        continue;
      }
    }
    // `Попытка`: два тела — `tryBody` и `catchBody`.
    if (node.kind === "TryStatement") {
      node.tryBody = insert(node.tryBody, node.span.start.line, owns(node.tryBody));
      node.catchBody = insert(node.catchBody, node.span.start.line, owns(node.catchBody));
    }
  }

  /**
   * Директивы `&НаСервере` стоят перед методом отдельными строками:
   * переносим их в узел метода (`directives`), иначе эмиттер не знает,
   * к какому методу они относятся. Препроцессор (`#…`) остаётся как есть.
   */
  private attachDirectives(items: A.ModuleItem[]): void {
    let pending: string[] = [];
    let pendingLeading: string[] = [];
    const out: A.ModuleItem[] = [];
    const flush = (): void => {
      for (const text of pending) out.push({ kind: "Directive", text, span: items[0]?.span ?? { file: this.file, start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: 1, offset: 0 } } });
      pending = [];
    };
    for (const item of items) {
      if (item.kind === "Directive" && item.text.trimStart().startsWith("&")) {
        pending.push(item.text);
        // Ведущие строки директивы — у метода (до его директив они печатаются).
        const dirNode = item as A.Node;
        if (dirNode.leadingLines) pendingLeading.push(...dirNode.leadingLines);
        continue;
      }
      if ((item.kind === "FunctionDecl" || item.kind === "ProcedureDecl") && pending.length > 0) {
        item.directives = [...(item.directives ?? []), ...pending];
        pending = [];
        if (pendingLeading.length > 0) {
          const mnode = item as A.Node;
          mnode.leadingLines = [...pendingLeading, ...(mnode.leadingLines ?? [])];
          pendingLeading = [];
        }
        out.push(item);
        continue;
      }
      // Другая конструкция между директивой и методом — директивы остаются строками.
      flush();
      pendingLeading = [];
      out.push(item);
    }
    flush();
    items.length = 0;
    items.push(...out);
  }

  /**
   * `#1c`: `1` и `c` читаются и как число+идентификатор, и (из-за склейки
   * чисел с точками) как одна лексема `1c`.
   */
  private isPlatformTypeDirective(): boolean {
    // `cur()` — сам `#`, так что смотрим на следующие токены.
    const a = this.peek(1);
    const b = this.peek(2);
    if (a.type === "number" && a.lexeme === "1" && b.type === "ident" && b.lexeme.toLowerCase() === "c") return true;
    return a.type === "ident" && a.lexeme.toLowerCase() === "1c";
  }

  /** Текст строки исходника (1-based) без перевода строки. */
  private sourceLine(line: number): string {
    if (this.source.length === 0) return "";
    const lines = this.source.split(/\r?\n/);
    return lines[line - 1] ?? "";
  }

  /**
   * Отступ строк исходника — дословно (табы/пробелы как в файле): эмиттер
   * печатает блоки с `depth`, но рядом с кодом 1С стоят «сырые» строки, и
   * отступ у них должен совпадать с исходником.
   */
  private rawIndent(line: number): string {
    const text = this.sourceLine(line);
    return /^[ \t]*/.exec(text)?.[0] ?? "";
  }

  /**
   * 1С допускает отсутствие `;` перед концом блока / концом метода / строкой
   * препроцессора. Без этого весь «обычный» `.bsl` не разбирается.
   */
  private statementEnd(): void {
    if (this.eatPunct(";")) return;
    const t = this.cur();
    if (
      this.atEof() ||
      (t.type === "punct" && t.lexeme === "#") ||
      (t.type === "keyword" &&
        [
          "конецфункции",
          "конецпроцедуры",
          "конецесли",
          "конеццикла",
          "конецпопытки",
          "иначе",
          "иначеесли",
          "исключение",
        ].includes(t.key))
    ) {
      return;
    }
    this.fail(t, 'Ожидался символ ";"');
  }

  /**
   * Начинается ли следующий оператор сразу после имени (1С-литерал без скобок
   * до `;` на той же строке всё равно считается оператором).
   */
  private startsNewStatement(): boolean {
    const next = this.cur();
    if (next.type === "eof") return false;
    if (next.type === "string" || next.type === "number" || next.type === "date") return true;
    if (next.type === "ident") return true;
    if (next.type === "punct" && next.lexeme === "(") return false;
    return false;
  }

  /** Строка исходника без ведущего отступа (эмиттер добавит свой). */
  private sourceLineContent(line: number): string {
    return this.sourceLine(line).replace(/^\s+/, "").trimEnd();
  }

  /** Регистр символа препроцессора важен (`&НаСервереБезКонтекста`). */
  private readDirectiveText(startTok: Token): string {
    // Собираем токены до конца строки и печатаем исходную строку целиком —
    // регистр, отступы и внутренние пробелы сохраняются как в источнике.
    const line = startTok.span.start.line;
    while (!this.atEof() && this.cur().span.start.line === line) this.pos++;
    return this.sourceLineContent(line);
  }

  /** Дошли до последнего токена строки, где начиналась директива. */
  private atLineEndOf(start: { span: Span }): boolean {
    const next = this.tokens[this.pos + 1];
    return this.atEof() || !next || next.span.start.line !== start.span.start.line;
  }

  private recoverToModuleBoundary(): void {
    // Skip until we see a token that can start a module item or EOF.
    while (!this.atEof()) {
      const t = this.cur();
      if (
        t.type === "keyword" &&
        ["функция", "процедура", "конецфункции", "конецпроцедуры", "тип"].includes(t.key)
      ) {
        return;
      }
      this.pos++;
    }
  }

  private parseModuleItem(): A.ModuleItem {
    this.skipComments();
    // Узел начинается на собственном токене (не на болтающейся Punct `#`).
    this.punctStart = this.cur().span.start;
    // Директива привязки платформенного типа: `#1c X = Y;`
    // В модулях 1С `#` — ещё и разметка областей (`#Область Имя`,
    // `#КонецОбласти`, `#Если …`), её пропускаем до конца строки.
    if (this.isPunct("#")) {
      const is1c = this.isPlatformTypeDirective();
      if (is1c) return this.parsePlatformTypeMap();
      const tok = this.cur();
      // `#Область`, `#Если`, `#Иначе`, `#КонецЕсли` — печатаются дословно.
      const text = this.readDirectiveText(tok);
      return { kind: "Directive", text, span: { ...tok.span, start: this.punctStart ?? tok.span.start } } as A.ModuleItem;
    }
    // Директивы препроцессора (`&НаСервере`, `&НаКлиенте`, `&НаСервереБезКонтекста`):
    // на `&` начинается и объявление свойства формы (`&Документ.Товары`) —
    // при построчной компиляции такие строки просто пропускаются.
    // Директива компилятора перед методом (`&НаСервере`) — дословно.
    if (this.isPunct("&")) {
      const tok = this.cur();
      const text = this.readDirectiveText(tok);
      return { kind: "Directive", text, span: { ...tok.span, start: this.punctStart ?? tok.span.start } } as A.ModuleItem;
    }
    if (this.isKeyword("тип")) return this.parseTypeAlias();
    if (this.isKeyword("функция")) return this.parseFunction();
    if (this.isKeyword("процедура")) return this.parseProcedure();
    // Голая стрелочная форма на уровне модуля: `Имя = (p) => expr;`. Здесь это
    // однозначно объявление функции (не присваивание), т.к. виден `=>`.
    if (this.peek().type === "ident" && this.looksLikeArrowAssignment()) {
      return this.parseBareArrowFunction();
    }
    return this.parseStatement();
  }

  /** `#1c СправочникСсылка.Номенклатура = НоменклатураСсылка;` */
  private parsePlatformTypeMap(): A.PlatformTypeMap {
    const start = this.cur().span;
    this.pos++; // '#'
    // Лексер разбивает `1c` на число `1` и идентификатор `c`.
    const one = this.cur().type === "ident" && this.cur().lexeme.toLowerCase() === "1c";
    const is1 = this.cur().type === "number" && this.cur().lexeme === "1";
    const isC = this.peek(1).type === "ident" && this.peek(1).lexeme.toLowerCase() === "c";
    if (!one && !(is1 && isC)) {
      this.fail(this.cur(), "Ожидалось '#1c <ПлатформенныйТип> = <ИмяТипа>;'");
    }
    this.pos += one ? 1 : 2;
    const platformName = this.expectIdent().lexeme;
    this.expectOperator("=");
    const aliasName = this.expectIdent().lexeme;
    const semi = this.expectPunct(";");
    return {
      kind: "PlatformTypeMap",
      platformName,
      aliasName,
      span: this.joinSpan(start, semi.span),
    };
  }

  // ===== type aliases & types =====

  private parseTypeAlias(): A.TypeAliasDecl {
    const start = this.startOf(this.expectKeyword("тип"));
    const name = this.expectIdent();
    const typeParams = this.parseTypeParamNames();
    this.expectOperator("=");
    const type = this.parseTypeExpr();
    this.expectPunct(";");
    return {
      kind: "TypeAliasDecl",
      name: name.lexeme,
      typeParams,
      type,
      span: this.joinSpan(start, this.tokens[this.pos - 1]!.span),
    };
  }

  private parseTypeExpr(): A.TypeExpr {
    // An empty slot before `>` (e.g. `Тип<A|>`) means an unconstrained type
    // parameter.
    if (this.isToken("|") && this.peek(1).type === "operator" && this.peek(1).lexeme === ">") {
      return { kind: "NamedType", parts: ["__empty"], span: this.cur().span };
    }
    const first = this.parsePrimaryType();
    if (!this.isToken("|")) return first;
    const members: A.TypeExpr[] = [first];
    while (this.eatToken("|")) {
      members.push(this.parsePrimaryType());
    }
    return {
      kind: "UnionType",
      members,
      span: this.joinSpan(first.span, members[members.length - 1]!.span),
    };
  }

  private parsePrimaryType(): A.TypeExpr {
    // `Структура<{…}>` и сокращённая форма `{…}` в позиции типа (после `:`,
    // `=>`, `=`, в `<…>`). В позиции значения `{…}` — это литерал структуры.
    if (this.isStructKeyword() || this.isPunct("{")) {
      return this.parseStructType();
    }
    // Функциональный тип: `(А: Тип, Б: Тип) => Тип`.
    if (this.isPunct("(") && this.looksLikeFuncType()) {
      return this.parseFuncType();
    }
    if (this.eatPunct("(")) {
      const inner = this.parseTypeExpr();
      this.expectPunct(")");
      return inner;
    }
    return this.parseNamedOrGenericType();
  }

  /**
   * После `)` идёт `=>` — значит это тип функции, а не скобочная группа.
   * Смотрим вперёд, балансируя скобки.
   */
  private looksLikeFuncType(): boolean {
    let depth = 0;
    for (let i = this.pos; i < this.tokens.length; i++) {
      const t = this.tokens[i]!;
      if (t.type === "eof") return false;
      if (t.type === "punct") {
        if (t.lexeme === "(") depth++;
        else if (t.lexeme === ")") {
          depth--;
          if (depth === 0) {
            const next = this.tokens[i + 1];
            return next?.type === "operator" && next?.lexeme === "=>";
          }
        }
      }
    }
    return false;
  }

  /** `(А: Тип, Б: Тип) => Тип` */
  private parseFuncType(): A.FuncType {
    const start = this.cur().span;
    this.expectPunct("(");
    const params: A.TypeExpr[] = [];
    if (!this.isPunct(")")) {
      params.push(this.parseFuncTypeParam());
      while (this.eatPunct(",")) params.push(this.parseFuncTypeParam());
    }
    this.expectPunct(")");
    this.expectOperator("=>");
    const returnType = this.parseTypeExpr();
    return {
      kind: "FuncType",
      params,
      returnType,
      span: this.joinSpan(start, returnType.span),
    };
  }

  /** Параметр типа функции: `Имя: Тип`, `Тип` или пустой (`()`). */
  private parseFuncTypeParam(): A.TypeExpr {
    if (this.peek().type === "ident" && this.peek(1).type === "punct" && this.peek(1).lexeme === ":") {
      this.pos += 2;
    }
    return this.parseTypeExpr();
  }

  private isStructKeyword(): boolean {
    const t = this.cur();
    return t.type === "ident" && t.key === "структура" && this.peek(1).type === "operator" && this.peek(1).lexeme === "<";
  }

  private parseNamedOrGenericType(): A.TypeExpr {
    const parts: string[] = [];
    const startTok = this.cur().type === "ident" || this.cur().type === "keyword" ? this.cur() : null;
    const first = this.cur();
    if (first.type !== "ident" && !this.isTypeKeywordAsIdent()) {
      this.fail(first, "Ожидалось имя типа");
    }
    // Лексер склеивает `А.Б` в один токен-идентификатор — разбиваем по точкам.
    parts.push(...this.cur().lexeme.split("."));
    this.pos++;
    while (this.isPunct(".")) {
      this.pos++;
      parts.push(...this.expectIdent().lexeme.split("."));
    }
    const named: A.NamedType = {
      kind: "NamedType",
      parts,
      span: this.joinSpan(startTok!.span, this.tokens[this.pos - 1]!.span),
    };
    if (this.isOperator("<")) {
      this.pos++;
      const args: A.TypeExpr[] = [this.parseTypeExpr()];
      while (this.eatPunct(",")) {
        args.push(this.parseTypeExpr());
      }
      this.expectOperator(">");
      return {
        kind: "GenericType",
        name: named,
        args,
        span: this.joinSpan(named.span, this.tokens[this.pos - 1]!.span),
      };
    }
    return named;
  }

  /** Keywords like `Неопределено`, `Null`, `Тип`, `Истина` may appear as type names. */
  private isTypeKeywordAsIdent(): boolean {
    const t = this.cur();
    if (t.type !== "keyword") return false;
    return ["неопределено", "null", "тип", "строка", "число", "булево", "дата"].includes(t.key);
  }

  private parseStructType(): A.StructType {
    const start = this.startOf(this.cur());
    let wrapped = false;
    if (this.isStructKeyword()) {
      this.pos++; // `Структура`
      this.expectOperator("<");
      wrapped = true;
    }
    this.expectPunct("{");
    const fields: A.StructFieldType[] = [];
    // EOF (недописанный файл, обрезка при проверке) — не поле структуры.
    if (!this.isPunct("}") && !this.atEof()) {
      fields.push(this.parseStructField());
      while (this.eatPunct(",")) {
        if (this.isPunct("}")) break; // trailing comma
        fields.push(this.parseStructField());
      }
    }
    this.expectPunct("}");
    if (wrapped) this.expectOperator(">");
    return {
      kind: "StructType",
      fields,
      span: this.joinSpan(start, this.tokens[this.pos - 1]!.span),
    };
  }

  private parseStructField(): A.StructFieldType {
    this.skipComments();
    const nameTok = this.cur();
    if (nameTok.type !== "ident" && nameTok.type !== "keyword") {
      this.fail(nameTok, "Ожидалось имя поля структуры");
    }
    this.pos++;
    const optional = this.eatToken("?");
    this.expectPunct(":");
    const type = this.parseTypeExpr();
    return {
      name: nameTok.lexeme,
      optional,
      type,
      span: this.joinSpan(nameTok.span, type.span),
    };
  }

  // ===== routines =====

  private parseFunction(): A.FunctionDecl {
    const start = this.startOf(this.expectKeyword("функция"));
    const nameTok = this.expectIdent();
    const typeParams = this.parseTypeParamNames();
    // После имени функции — до `КонецФункции` комментарии сохраняются как RawLine.
    this.headerLines = [];
    const dashLine = nameTok.span.start.line;
    this.spacingComments(dashLine, dashLine + 3);
    const params = this.parseParamList();
    let returnType: A.TypeExpr | null = null;
    if (this.eatPunct(":")) {
      returnType = this.parseTypeExpr();
    }
    const exportKw = this.eatKeyword("экспорт");
    // Сахар: `Функция Имя(p) => expr;` (или с блоком `{ … }` — TODO(lambdas)).
    if (this.isOperator("=>")) return this.finishArrowFunction(start, nameTok, typeParams, params, returnType, exportKw);
    const body = this.parseStatementList(["конецфункции"]);
    this.expectKeyword("конецфункции");
    this.eatPunct(";");
    return {
      kind: "FunctionDecl",
      name: nameTok.lexeme,
      typeParams,
      params,
      returnType,
      export: exportKw,
      body,
      span: this.joinSpan(start, this.tokens[this.pos - 1]!.span),
      headerLines: this.headerLines,
    };
  }

  /**
   * Разбор стрелочной формы после `Функция Имя(params) [: Тип] [Экспорт] =>`.
   * Поддерживается одно выражение (`=> expr;`); блок `{ … }` отложен.
   */
  private finishArrowFunction(
    start: Span,
    nameTok: import("../lexer/token.js").Token,
    typeParams: string[],
    params: A.Param[],
    returnType: A.TypeExpr | null,
    exportKw: boolean,
  ): A.FunctionDecl {
    this.expectOperator("=>");
    const expr = this.parseExpr();
    const semi = this.expectPunct(";");
    const ret: A.Statement = {
      kind: "ReturnStatement",
      value: expr,
      span: expr.span,
    };
    return {
      kind: "FunctionDecl",
      name: nameTok.lexeme,
      arrow: true,
      typeParams,
      params,
      returnType,
      export: exportKw,
      body: [ret],
      span: this.joinSpan(start, semi.span),
    };
  }

  private parseProcedure(): A.ProcedureDecl {
    const start = this.startOf(this.expectKeyword("процедура"));
    const nameTok = this.expectIdent();
    const typeParams = this.parseTypeParamNames();
    this.headerLines = [];
    this.spacingComments(nameTok.span.start.line, nameTok.span.start.line + 2);
    const params = this.parseParamList();
    const exportKw = this.eatKeyword("экспорт");
    const body = this.parseStatementList(["конецпроцедуры"]);
    this.expectKeyword("конецпроцедуры");
    this.eatPunct(";");
    return {
      kind: "ProcedureDecl",
      name: nameTok.lexeme,
      typeParams,
      params,
      export: exportKw,
      body,
      span: this.joinSpan(start, this.tokens[this.pos - 1]!.span),
      headerLines: this.headerLines,
    };
  }

  /** `<T, U>` type-parameter list; returns [] when absent. */
  private parseTypeParamNames(): string[] {
    if (!(this.isOperator("<") && this.peek(1).type === "ident")) return [];
    this.pos++;
    const names: string[] = [this.expectIdent().lexeme];
    while (this.eatPunct(",")) names.push(this.expectIdent().lexeme);
    this.expectOperator(">");
    return names;
  }

  private parseParamList(): A.Param[] {
    this.expectPunct("(");
    const params: A.Param[] = [];
    if (!this.isPunct(")")) {
      params.push(this.parseParam());
      while (this.eatPunct(",")) {
        params.push(this.parseParam());
      }
    }
    this.expectPunct(")");
    return params;
  }

  private parseParam(): A.Param {
    // 1C by-value marker: `Знач Параметр`.
    const byValue = this.isKeyword("знач");
    if (byValue) this.pos++;
    // `*` — единственный параметр «на любой остаток» (стандарт 1С/БСП).
    if (this.isOperator("*")) {
      const star = this.cur();
      this.pos++;
      return {
        name: "*",
        nameSpan: star.span,
        type: null,
        byValue: false,
        defaultValue: null,
        span: star.span,
      };
    }
    const nameTok = this.expectIdent();
    let type: A.TypeExpr | null = null;
    if (this.eatPunct(":")) type = this.parseTypeExpr();
    let defaultValue: A.Expr | null = null;
    // `Параметр: Тип` (return/out) or `Параметр: Тип = <T>` (type parameter).
    if (this.isOperator("=") && this.peek(1).type === "operator" && this.peek(1).lexeme === "<") {
      this.pos += 2;
      const tname = this.expectIdent();
      this.expectOperator(">");
      return {
        name: nameTok.lexeme,
        nameSpan: nameTok.span,
        type,
        typeParam: tname.lexeme,
        byValue,
        defaultValue: null,
        span: this.joinSpan(nameTok.span, this.tokens[this.pos - 1]!.span),
      };
    }
    // 1C default parameter value: `Параметр = Значение` (also `Параметр = Неопределено`).
    if (this.eatOperator("=")) {
      this.suppressComparison = true;
      try {
        defaultValue = this.parseExpr();
      } finally {
        this.suppressComparison = false;
      }
    }
    return {
      name: nameTok.lexeme,
      nameSpan: nameTok.span,
      type,
      byValue,
      defaultValue,
      span: this.joinSpan(nameTok.span, this.tokens[this.pos - 1]!.span),
    };
  }

  // ===== statements =====

  private parseStatementList(terminators: string[]): A.Statement[] {
    const out: A.Statement[] = [];
    let lastPos = -1;
    while (!this.atEof()) {
      if (this.pos === lastPos) this.pos++;
      lastPos = this.pos;
      if (this.atEof()) break;
      this.skipComments();
      if (this.atEof()) break;
      const t = this.cur();
      // Строка препроцессора (`#…`) — это оператор, а не терминатор:
      // `#КонецЕсли` закрывает ветку препроцессора, а не `КонецЕсли` языка.
      if (t.type === "punct" && t.lexeme === "#") {
        out.push(this.parseStatement());
        continue;
      }
      if (t.type === "keyword" && terminators.includes(t.key)) break;
      if (t.type === "keyword" && t.key === "конецфункции") break;
      if (t.type === "keyword" && t.key === "конецпроцедуры") break;
      try {
        out.push(this.parseStatement());
      } catch (e) {
        if (e instanceof ParseAbort) {
          this.skipStatement();
        } else {
          throw e;
        }
      }
    }
    return out;
  }

  private skipStatement(): void {
    while (!this.atEof()) {
      const t = this.cur();
      if (t.type === "punct" && t.lexeme === ";") {
        this.pos++;
        return;
      }
      if (
        t.type === "keyword" &&
        ["конецфункции", "конецпроцедуры", "если", "пока", "для"].includes(t.key)
      ) {
        return;
      }
      this.pos++;
    }
  }

  private parseStatement(): A.Statement {
    // Препроцессор внутри тела (`#Если … #Иначе … #КонецЕсли`) — дословно.
    if (this.isPunct("#")) {
      const tok = this.cur();
      const text = this.readDirectiveText(tok);
      return { kind: "Preprocessor", text, span: tok.span };
    }
    // Локальный псевдоним типа (`Тип ИнлайнЧисло = Число;`) пишется внутри
    // модуля, процедуры или функции; понижения не требует — тип стирается.
    if (this.isKeyword("функция") || this.isKeyword("процедура")) {
      const start = this.cur().span;
      const routine =
        this.cur().key === "функция" ? this.parseFunction() : this.parseProcedure();
      return {
        kind: "NestedRoutine",
        routine,
        span: this.joinSpan(start, routine.span),
      };
    }
    // `Тип = …` — обычная переменная (в 1С `Тип` не зарезервирован для
    // объявлений); локальный псевдоним — только `Тип Имя = …`.
    if (this.isKeyword("тип") && this.peek(1).type === "ident") {
      const alias = this.parseTypeAlias();
      return {
        kind: "LocalTypeAlias",
        name: alias.name,
        typeParams: alias.typeParams,
        type: alias.type,
        span: alias.span,
      };
    }
    if (this.isKeyword("перем")) return this.parseLegacyVarDecl();
    if (this.isKeyword("прервать")) return this.parseSimpleControl("BreakStatement", "прервать");
    if (this.isKeyword("продолжить")) return this.parseSimpleControl("ContinueStatement", "продолжить");
    if (this.isKeyword("если")) return this.parseIf();
    if (this.isKeyword("пока")) return this.parseWhile();
    if (this.isKeyword("для")) return this.parseFor();
    if (this.isKeyword("возврат")) return this.parseReturn();
    if (this.isKeyword("попытка")) return this.parseTry();
    return this.parseVarDeclOrAssignOrCall();
  }

  private parseSimpleControl(
    kind: "BreakStatement" | "ContinueStatement",
    word: string,
  ): A.Statement {
    const start = this.startOf(this.expectKeyword(word));
    this.statementEnd();
    return { kind, span: this.joinSpan(start, this.tokens[this.pos - 1]!.span) } as A.Statement;
  }

  private parseLegacyVarDecl(): A.LegacyVarDecl {
    const start = this.startOf(this.expectKeyword("перем"));
    const names = [this.expectIdent().lexeme];
    while (this.eatPunct(",")) names.push(this.expectIdent().lexeme);
    this.statementEnd();
    return {
      kind: "LegacyVarDecl",
      names,
      span: this.joinSpan(start, this.tokens[this.pos - 1]!.span),
    };
  }

  private parseVarDeclOrAssignOrCall(): A.Statement {
    const startTok = this.cur();
    // `Тип = …` / `Строка = …` — имя из типа-ключевого слова в роли переменной.
    if (startTok.type === "keyword" && this.isTypeKeywordAsIdent() && this.peek(1).type === "operator" && this.peek(1).lexeme === "=") {
      const nameTok = this.cur();
      this.pos++;
      this.expectOperator("=");
      const value = this.parseExpr();
      this.statementEnd();
      return {
        kind: "AssignStatement",
        target: { kind: "NameExpression", name: nameTok.lexeme, span: nameTok.span },
        value,
        span: this.joinSpan(startTok.span, this.tokens[this.pos - 1]!.span),
      };
    }

    // Сахар-функция без `Функция`: `Имя = (p: T) => expr;` или
    // `Имя = (p: T): U => expr;`. Отличается от присваивания наличием `=>`
    // после списка параметров.
    if (this.peek().type === "ident" && this.looksLikeArrowAssignment()) {
      const fn = this.parseBareArrowFunction();
      return { kind: "NestedRoutine", routine: fn, span: fn.span };
    }

    // Typed declaration: Ident ":" TypeExpr [ "=" Expr ] ";"
    if (this.peek().type === "ident" && this.peek(1).type === "punct" && this.peek(1).lexeme === ":") {
      const nameTok = this.expectIdent();
      this.expectPunct(":");
      const type = this.parseTypeExpr();
      let init: A.Expr | null = null;
      if (this.eatOperator("=")) init = this.parseExpr();
      this.statementEnd();
      return {
        kind: "VarDeclStatement",
        name: nameTok.lexeme,
        type,
        init,
        span: this.joinSpan(startTok.span, this.tokens[this.pos - 1]!.span),
      };
    }

    // Statement-level assignment: `LValue = Expr;`. We distinguish this from
    // a comparison by attempting assignment first via backtracking: a line
    // whose top-level `=` is not followed by a semicolon before EOF/`конец`
    // is re-parsed as an expression statement.
    if (this.looksLikeAssignment()) {
      const target = this.parsePostfix();
      if (!isLValue(target)) {
        this.diagnostics.error(target.span, "Слева от '=' должно быть имя, свойство или индексация", "E2002");
      }
      this.expectOperator("=");
      const value = this.parseExpr();
      this.statementEnd();
      return {
        kind: "AssignStatement",
        target: target as A.LValue,
        value,
        span: this.joinSpan(startTok.span, this.tokens[this.pos - 1]!.span),
      };
    }

    const expr = this.parseExpr();
    // 1С-литерал без скобок: `ВызватьИсключение "текст";` — имя + литерал.
    // Склеиваем в вызов с одним аргументом, чтобы не читать `;` как оператор.
    // 1С-литерал без скобок: `ВызватьИсключение "текст";`, `… Сообщение;`,
    // `… Х.Ошибка;` — следующий оператор начинается сразу после имени.
    if (this.startsNewStatement()) {
      const arg = this.parseExpr();
      this.statementEnd();
      const callee: A.CallExpression = {
        kind: "CallExpression",
        callee: expr,
        args: [arg],
        span: this.joinSpan(startTok.span, this.tokens[this.pos - 1]!.span),
      };
      return { kind: "CallStatement", call: callee, span: callee.span };
    }
    this.statementEnd();
    // `ВызватьИсключение;` без аргумента — тоже вызов (1С допускает).
    if (expr.kind !== "CallExpression" && expr.kind !== "NameExpression") {
      this.diagnostics.error(expr.span, "Ожидался оператор вызова процедуры/функции", "E2003");
    }
    if (expr.kind === "NameExpression") {
      const call: A.CallExpression = { kind: "CallExpression", callee: expr, args: [], span: expr.span };
      return { kind: "CallStatement", call, span: this.joinSpan(startTok.span, this.tokens[this.pos - 1]!.span) };
    }
    return {
      kind: "CallStatement",
      call: expr as A.CallExpression,
      span: this.joinSpan(startTok.span, this.tokens[this.pos - 1]!.span),
    };
  }

  /**
   * Look ahead from the current token and decide whether the statement is an
   * assignment: a lvalue followed by a top-level `=`. Parentheses/brackets are
   * balanced; the scan stops at `;` or at a routine/block terminator.
   */
  /**
   * `Имя = ( … ) [: Тип] => …` — стрелочная функция без ключевого слова
   * `Функция`. Проверяет токены, не разбирая: `ident`, `=`, `(`, баланс
   * скобок, затем необязательный `: Тип`, затем `=>`.
   */
  private looksLikeArrowAssignment(): boolean {
    if (this.peek(1).type !== "operator" || this.peek(1).lexeme !== "=") return false;
    if (this.peek(2).type !== "punct" || this.peek(2).lexeme !== "(") return false;
    let depth = 0;
    for (let i = this.pos + 2; i < this.tokens.length; i++) {
      const t = this.tokens[i]!;
      if (t.type === "eof") return false;
      if (t.type === "punct") {
        if (t.lexeme === "(" || t.lexeme === "[" || t.lexeme === "{") depth++;
        else if (t.lexeme === ")" || t.lexeme === "]" || t.lexeme === "}") {
          depth--;
          if (depth === 0) {
            // После `)` — либо `=>`, либо `: Тип =>`.
            let j = i + 1;
            if (this.tokens[j]?.type === "punct" && this.tokens[j]?.lexeme === ":") {
              // Пропускаем TypeExpr до `=>` (без вложенных `=>`).
              j++;
              while (j < this.tokens.length) {
                const tj = this.tokens[j]!;
                if (tj.type === "operator" && tj.lexeme === "=>") return true;
                if (tj.type === "operator" && tj.lexeme === "=") return false;
                if (tj.type === "punct" && tj.lexeme === ";") return false;
                j++;
              }
              return false;
            }
            return this.tokens[j]?.type === "operator" && this.tokens[j]?.lexeme === "=>";
          }
        }
      }
    }
    return false;
  }

  /** Разбор `Имя = (p: T) [: U] => expr;` в FunctionDecl (эквивалент `Функция`). */
  private parseBareArrowFunction(): A.FunctionDecl {
    const start = this.cur().span;
    const nameTok = this.expectIdent();
    this.expectOperator("=");
    // После имени функции — до `КонецФункции` комментарии сохраняются как RawLine.
    this.headerLines = [];
    const dashLine = nameTok.span.start.line;
    this.spacingComments(dashLine, dashLine + 3);
    const params = this.parseParamList();
    let returnType: A.TypeExpr | null = null;
    if (this.eatPunct(":")) returnType = this.parseTypeExpr();
    this.expectOperator("=>");
    const expr = this.parseExpr();
    const semi = this.expectPunct(";");
    return {
      kind: "FunctionDecl",
      name: nameTok.lexeme,
      arrow: true,
      typeParams: [],
      params,
      returnType,
      export: false,
      body: [{ kind: "ReturnStatement", value: expr, span: expr.span }],
      span: this.joinSpan(start, semi.span),
    };
  }

  private looksLikeAssignment(): boolean {
    let depth = 0;
    for (let i = this.pos; ; i++) {
      const t = this.tokens[i];
      if (!t || t.type === "eof") return false;
      if (t.type === "operator" && t.lexeme === "<" && depth === 0) {
        // Parameters of a generic declaration look like comparisons; stop.
        const prev = this.tokens[i - 1];
        if (prev && prev.type === "ident" && this.tokens[i + 1]?.type === "ident") return false;
      }
      if (t.type === "punct") {
        if (t.lexeme === "(" || t.lexeme === "[" || t.lexeme === "{") depth++;
        else if (t.lexeme === ")" || t.lexeme === "]" || t.lexeme === "}") depth--;
        else if (t.lexeme === ";" && depth === 0) return false;
      }
      if (t.type === "operator" && t.lexeme === "=" && depth === 0) {
        const prev = this.tokens[i - 1];
        if (!prev) return false;
        // `Тип T<A, B> = ...` and `Функция F<T>(...)`: the `=` follows a type
        // parameter closure, not a bare lvalue.
        if (prev.type === "operator" && prev.lexeme === ">") return false;
        // После `)` — сравнение в условии (`Если Не Метод(X) = Ложь Тогда`):
        // lvalue вызова в 1С нет. После `]` — присваивание элементу массива
        // (`Массив[Х.К] = Значение`).
        if (prev.type === "punct" && prev.lexeme === ")") return false;
        if (prev.type === "punct" && prev.lexeme === "]") return true;
        return prev.type === "ident" || prev.type === "keyword";
      }
      if (
        t.type === "keyword" &&
        ["конецфункции", "конецпроцедуры", "конецесли", "конеццикла", "иначе", "тогда"].includes(t.key)
      ) {
        return false;
      }
    }
  }

  private parseIf(): A.IfStatement {
    const start = this.startOf(this.expectKeyword("если"));
    const branches: A.IfBranch[] = [];
    const firstCond = this.parseExpr();
    this.expectKeyword("тогда");
    const firstBody = this.parseStatementList(["иначеесли", "иначе", "конецесли"]);
    branches.push({
      condition: firstCond,
      body: firstBody,
      span: this.joinSpan(firstCond.span, firstBody[firstBody.length - 1]?.span ?? firstCond.span),
    });
    while (this.isKeyword("иначеесли")) {
      this.pos++;
      const cond = this.parseExpr();
      this.expectKeyword("тогда");
      const body = this.parseStatementList(["иначеесли", "иначе", "конецесли"]);
      branches.push({
        condition: cond,
        body,
        span: this.joinSpan(cond.span, body[body.length - 1]?.span ?? cond.span),
      });
    }
    let elseBody: A.Statement[] | null = null;
    if (this.eatKeyword("иначе")) {
      elseBody = this.parseStatementList(["конецесли"]);
    }
    this.expectKeyword("конецесли");
    this.eatPunct(";");
    return {
      kind: "IfStatement",
      branches,
      elseBody,
      span: this.joinSpan(start, this.tokens[this.pos - 1]!.span),
    };
  }

  private parseWhile(): A.WhileStatement {
    const start = this.startOf(this.expectKeyword("пока"));
    const condition = this.parseExpr();
    this.expectKeyword("цикл");
    const body = this.parseStatementList(["конеццикла"]);
    this.expectKeyword("конеццикла");
    this.eatPunct(";");
    return {
      kind: "WhileStatement",
      condition,
      body,
      span: this.joinSpan(start, this.tokens[this.pos - 1]!.span),
    };
  }

  private parseFor(): A.ForStatement | A.ForEachStatement {
    const start = this.startOf(this.expectKeyword("для"));
    if (this.eatKeyword("каждого")) {
      const variableTok = this.expectIdent();
      this.expectKeyword("из");
      const collection = this.parseExpr();
      this.expectKeyword("цикл");
      const body = this.parseStatementList(["конеццикла"]);
      this.expectKeyword("конеццикла");
      this.eatPunct(";");
      return {
        kind: "ForEachStatement",
        variable: variableTok.lexeme,
        collection,
        body,
        span: this.joinSpan(start, this.tokens[this.pos - 1]!.span),
      };
    }
    const variableTok = this.cur();
    if (variableTok.type !== "ident") {
      this.fail(variableTok, "В цикле 'Для' допустима только простая переменная");
    }
    this.pos++;
    this.expectOperator("=");
    const from = this.parseExpr();
    this.expectKeyword("по");
    const to = this.parseExpr();
    this.expectKeyword("цикл");
    const body = this.parseStatementList(["конеццикла"]);
    this.expectKeyword("конеццикла");
    this.eatPunct(";");
    return {
      kind: "ForStatement",
      variable: variableTok.lexeme,
      from,
      to,
      body,
      span: this.joinSpan(start, this.tokens[this.pos - 1]!.span),
    };
  }

  private parseReturn(): A.ReturnStatement {
    const start = this.startOf(this.expectKeyword("возврат"));
    let value: A.Expr | null = null;
    // `Возврат` может стоять без значения перед концом блока/функции/строки.
    const isBlockEnd = (): boolean => {
      const t = this.cur();
      return (
        this.atEof() ||
        (t.type === "keyword" &&
          ["конецфункции", "конецпроцедуры", "конецесли", "конеццикла", "конецпопытки", "иначе", "иначеесли", "исключение"].includes(t.key)) ||
        (t.type === "punct" && (t.lexeme === ";" || t.lexeme === "#"))
      );
    };
    if (!isBlockEnd()) value = this.parseExpr();
    // 1С допускает `Возврат X` без `;` перед `КонецФункции`/`КонецПроцедуры`.
    if (!this.eatPunct(";")) {
      const t = this.cur();
      const okEnd =
        this.atEof() ||
        (t.type === "keyword" && ["конецфункции", "конецпроцедуры", "конецесли", "конеццикла", "конецпопытки", "иначе", "иначеесли", "исключение"].includes(t.key)) ||
        (t.type === "punct" && t.lexeme === "#");
      if (!okEnd) {
        this.fail(t, 'Ожидался символ ";"');
      }
    }
    return {
      kind: "ReturnStatement",
      value,
      span: this.joinSpan(start, this.tokens[this.pos - 1]!.span),
    };
  }

  private parseTry(): A.TryStatement {
    const start = this.startOf(this.expectKeyword("попытка"));
    const tryBody = this.parseStatementList(["исключение", "конецпопытки"]);
    let catchBody: A.Statement[] = [];
    if (this.eatKeyword("исключение")) {
      catchBody = this.parseStatementList(["конецпопытки"]);
    }
    this.expectKeyword("конецпопытки");
    this.eatPunct(";");
    return {
      kind: "TryStatement",
      tryBody,
      catchBody,
      span: this.joinSpan(start, this.tokens[this.pos - 1]!.span),
    };
  }

  // ===== expressions, precedence per §3 =====

  private parseExpr(): A.Expr {
    return this.parseOr();
  }

  private parseOr(): A.Expr {
    let left = this.parseNullish();
    while (this.isKeyword("или")) {
      this.pos++;
      const right = this.parseNullish();
      left = bin("Или", left, right);
    }
    return left;
  }

  /**
   * `A ?? B` — coalesce: берётся `A`, если оно не `Неопределено`, иначе `B`.
   * Левоассоциативно (`A ?? B ?? C` = `(A ?? B) ?? C`).
   */
  private parseNullish(): A.Expr {
    let left = this.parseAnd();
    while (this.isOperator("??")) {
      const opTok = this.cur();
      this.pos++;
      const right = this.parseAnd();
      left = {
        kind: "NullishExpression",
        left,
        right,
        span: join(left.span, right.span),
      };
      void opTok;
    }
    return left;
  }

  private parseAnd(): A.Expr {
    let left = this.parseNot();
    while (this.isKeyword("и")) {
      this.pos++;
      const right = this.parseNot();
      left = bin("И", left, right);
    }
    return left;
  }

  private parseNot(): A.Expr {
    if (this.isKeyword("не")) {
      const start = this.cur().span;
      this.pos++;
      const operand = this.parseNot();
      return { kind: "UnaryExpression", operator: "Не", operand, span: join(start, operand.span) };
    }
    return this.parseRel();
  }

  private parseRel(): A.Expr {
    let left = this.parseAdd();
    while (
      !this.suppressComparison &&
      (this.isOperator("=") ||
        this.isOperator("<>") ||
        this.isOperator("<") ||
        this.isOperator("<=") ||
        this.isOperator(">") ||
        this.isOperator(">="))
    ) {
      const op = this.cur().lexeme as A.BinaryOperator;
      this.pos++;
      const right = this.parseAdd();
      left = bin(op, left, right);
    }
    return left;
  }

  private parseAdd(): A.Expr {
    let left = this.parseMul();
    while (this.isOperator("+") || this.isOperator("-")) {
      const op = this.cur().lexeme as A.BinaryOperator;
      this.pos++;
      const right = this.parseMul();
      left = bin(op, left, right);
    }
    return left;
  }

  private parseMul(): A.Expr {
    let left = this.parseUnary();
    while (this.isOperator("*") || this.isOperator("/") || this.isOperator("%")) {
      const op = this.cur().lexeme as A.BinaryOperator;
      this.pos++;
      const right = this.parseUnary();
      left = bin(op, left, right);
    }
    return left;
  }

  private parseUnary(): A.Expr {
    if (this.isOperator("+") || this.isOperator("-")) {
      const opTok = this.cur();
      this.pos++;
      const operand = this.parseUnary();
      return {
        kind: "UnaryExpression",
        operator: opTok.lexeme as A.UnaryOperator,
        operand,
        span: join(opTok.span, operand.span),
      };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): A.Expr {
    let expr = this.parsePrimary();
    for (;;) {
      if (this.isPunct(".")) {
        this.pos++;
        const propTok = this.cur();
        if (propTok.type !== "ident" && propTok.type !== "keyword") {
          this.fail(propTok, "Ожидалось имя свойства");
        }
        this.pos++;
        expr = {
          kind: "PropertyAccessExpression",
          object: expr,
          property: propTok.lexeme,
          span: join(expr.span, propTok.span),
        };
        continue;
      }
      if (this.isPunct("[")) {
        const open = this.cur().span;
        this.pos++;
        const index = this.parseExpr();
        const close = this.expectPunct("]");
        expr = { kind: "IndexAccessExpression", object: expr, index, span: join(expr.span, close.span) };
        void open;
        continue;
      }
      if (this.isPunct("(")) {
        const args = this.parseArgList();
        expr = {
          kind: "CallExpression",
          callee: expr,
          args,
          spaceAfterComma: this.spaceAfterComma,
          commaSpaces: this.commaSpaces,
          span: join(expr.span, this.tokens[this.pos - 1]!.span),
        };
        continue;
      }
      break;
    }
    return expr;
  }

  private parseArgList(): A.Expr[] {
    this.expectPunct("(");
    const args: A.Expr[] = [];
    this.commaSpaces = [];
    if (!this.isPunct(")")) {
      // 1С допускает пропущенные аргументы: `Метод(, Значение)`.
      args.push(this.isPunct(",") ? this.emptyArgument() : this.parseArgument());
      while (this.eatPunct(",")) {
        // Пробел после запятой в исходнике (`(А, Б)` vs `(А,Б)`); для
        // пропуска важен, потому что без пробела запятые «сливаются».
        const afterComma = this.cur();
        this.commaSpaces.push(afterComma.span.start.offset > this.tokens[this.pos - 1]!.span.end.offset);
        args.push(this.isPunct(",") || this.isPunct(")") ? this.emptyArgument() : this.parseArgument());
      }
    }
    this.spaceAfterComma = this.commaSpaces[0] ?? true;
    this.expectPunct(")");
    return args;
  }



  /**
   * Аргумент вызова. `( … ) [: Тип] => expr` — безымянная стрелочная
   * функция-значение (лямбда), иначе обычное выражение.
   */
  /** Пропущенный аргумент 1С (`Метод(, X)`): пустое значение = `Неопределено`. */
  private emptyArgument(): A.Expr {
    const tok = this.cur();
    // Только запятая/`)` на этом месте — пропуск; иначе это не пропуск,
    // а конец списка (`Неопределено` не превращаем в пустое).
    return { kind: "UndefinedLiteral", span: tok.span, emptyArg: true };
  }

  private parseArgument(): A.Expr {
    if (this.isPunct("(") && this.looksLikeLambda()) return this.parseLambda();
    return this.parseExpr();
  }

  /** Проверка префикса `( … )` с последующим `=>` (или `: Тип =>`). */
  private looksLikeLambda(): boolean {
    let depth = 0;
    for (let i = this.pos; i < this.tokens.length; i++) {
      const t = this.tokens[i]!;
      if (t.type === "eof") return false;
      if (t.type === "punct") {
        if (t.lexeme === "(") depth++;
        else if (t.lexeme === ")") {
          depth--;
          if (depth === 0) {
            let j = i + 1;
            const after = this.tokens[j];
            if (after?.type === "punct" && after?.lexeme === ":") {
              j++;
              while (j < this.tokens.length) {
                const tj = this.tokens[j]!;
                if (tj.type === "operator" && tj.lexeme === "=>") return true;
                if (tj.type === "punct" && (tj.lexeme === "," || tj.lexeme === ")" || tj.lexeme === ";")) return false;
                j++;
              }
              return false;
            }
            return after?.type === "operator" && after?.lexeme === "=>";
          }
        }
      }
    }
    return false;
  }

  /** `(params) [: Тип] => expr` или `(params) [: Тип] => { …; Возврат …; }` */
  private parseLambda(): A.ArrowFunctionExpression {
    const start = this.cur().span;
    const params = this.parseParamList();
    let returnType: A.TypeExpr | null = null;
    if (this.eatPunct(":")) returnType = this.parseTypeExpr();
    this.expectOperator("=>");
    // Блочная лямбда: `{ операторы… }` (внутри — `Возврат значение;`).
    // В позиции выражения `{` иначе — литерал структуры, но после `=>` это
    // всегда блок.
    if (this.isPunct("{")) {
      const open = this.expectPunct("{");
      const block = this.parseBlockStatements();
      const close = this.expectPunct("}");
      const dummy: A.Expr = { kind: "UndefinedLiteral", span: open.span };
      return {
        kind: "ArrowFunctionExpression",
        params,
        returnType,
        body: dummy,
        block,
        span: this.joinSpan(start, close.span),
      };
    }
    const body = this.parseExpr();
    return {
      kind: "ArrowFunctionExpression",
      params,
      returnType,
      body,
      span: this.joinSpan(start, body.span),
    };
  }

  /** Операторы блока лямбды: до `}` (терминатор `}` — пунктуация, не ключевое слово). */
  private parseBlockStatements(): A.Statement[] {
    const out: A.Statement[] = [];
    let lastPos = -1;
    while (!this.atEof()) {
      if (this.pos === lastPos) this.pos++;
      lastPos = this.pos;
      this.skipComments();
      if (this.atEof()) break;
      const t = this.cur();
      if (t.type === "punct" && t.lexeme === "}") break;
      if (t.type === "keyword" && (t.key === "конецфункции" || t.key === "конецпроцедуры")) break;
      try {
        out.push(this.parseStatement());
      } catch (e) {
        if (e instanceof ParseAbort) this.skipStatement();
        else throw e;
      }
    }
    return out;
  }

  private parsePrimary(): A.Expr {
    const t = this.cur();

    if (t.type === "number") {
      this.pos++;
      return { kind: "NumberLiteral", value: t.value as number, raw: t.lexeme, span: t.span };
    }
    if (t.type === "string") {
      this.pos++;
      return { kind: "StringLiteral", value: t.value as string, raw: t.lexeme, span: t.span };
    }
    if (t.type === "date") {
      this.pos++;
      return { kind: "DateLiteral", raw: t.lexeme, span: t.span };
    }

    if (this.isKeyword("новый")) return this.parseNew();
    // Built-in value/type names used as values or call targets: `Дата()`,
    // `Число(...)`, `Булево(...)`, `Тип(...)`, `Строка(...)`, `NULL`/`Неопределено`
    // are handled above. A keyword type name followed by `.`/`(` is an expression.
    if (
      (t.type === "keyword" && this.isTypeKeywordAsIdent()) &&
      this.peek(1).type === "punct" &&
      (this.peek(1).lexeme === "(" || this.peek(1).lexeme === ".")
    ) {
      this.pos++;
      return { kind: "NameExpression", name: t.lexeme, span: t.span };
    }
    if (this.isKeyword("неопределено")) {
      this.pos++;
      return { kind: "UndefinedLiteral", span: t.span };
    }
    if (this.isKeyword("null")) {
      this.pos++;
      return { kind: "NullLiteral", span: t.span };
    }
    if (this.isKeyword("истина")) {
      this.pos++;
      return { kind: "BooleanLiteral", value: true, span: t.span };
    }
    if (this.isKeyword("ложь")) {
      this.pos++;
      return { kind: "BooleanLiteral", value: false, span: t.span };
    }

    // 1C ternary: ?( cond, then, else ). The `?` lexes as punctuation.
    if (this.isToken("?")) {
      return this.parseTernary();
    }

    // Литерал структуры: `{ Ключ: значение, … }`.
    if (this.isPunct("{")) {
      return this.parseStructLiteral();
    }
    // Литерал массива: `[ v1, v2, … ]`.
    if (this.isPunct("[")) {
      return this.parseArrayLiteral();
    }

    if (this.isPunct("(")) {
      this.pos++;
      const inner = this.parseExpr();
      this.expectPunct(")");
      return inner;
    }

    if (t.type === "ident") {
      this.pos++;
      if (t.lexeme.includes(".")) {
        const parts = t.lexeme.split(".");
        let expr: A.Expr = { kind: "NameExpression", name: parts[0]!, span: t.span };
        for (let i = 1; i < parts.length; i++) {
          expr = { kind: "PropertyAccessExpression", object: expr, property: parts[i]!, span: t.span };
        }
        return expr;
      }
      return { kind: "NameExpression", name: t.lexeme, span: t.span };
    }

    // Type names like `Тип("Строка")` and built-in values such as
    // `Число`, `Строка`, `Булево` are keywords in 1C but are valid callees.
    if (this.isTypeKeywordAsIdent()) {
      this.pos++;
      return { kind: "NameExpression", name: t.lexeme, span: t.span };
    }

    this.fail(t, "Ожидалось выражение");
  }

  /**
   * Литерал структуры: `{ Ключ: значение, Ключ2: значение }`.
   * Ключ — идентификатор (по правилам 1С для ключей структуры) или строка
   * (`"Ключ": …`); значения — любые выражения, в т.ч. вложенные `{…}`/`[…]`.
   * Семантику (типы, проверка ключей) делает чекер; эмиттер разворачивает в
   * `Новый Структура` + `.Вставить`.
   */
  private parseStructLiteral(): A.StructLiteralExpr {
    const open = this.expectPunct("{");
    const fields: A.StructLiteralField[] = [];
    if (!this.isPunct("}") && !this.atEof()) {
      fields.push(this.parseStructEntry());
      while (this.eatPunct(",")) {
        if (this.isPunct("}")) break; // trailing comma
        fields.push(this.parseStructEntry());
      }
    }
    const close = this.expectPunct("}");
    return { kind: "StructLiteralExpr", fields, span: join(open.span, close.span) };
  }

  private parseStructEntry(): A.StructLiteralField {
    this.skipComments();
    const keyTok = this.cur();
    let name: string;
    let quoted = false;
    if (keyTok.type === "string") {
      name = keyTok.value as string;
      quoted = true;
      this.pos++;
    } else if (keyTok.type === "ident" || keyTok.type === "keyword") {
      name = keyTok.lexeme;
      this.pos++;
    } else {
      this.fail(keyTok, "Ожидался ключ структуры");
    }
    this.expectPunct(":");
    const value = this.parseExpr();
    return {
      name,
      quoted,
      value,
      span: join(keyTok.span, value.span),
    };
  }

  /** Литерал массива: `[ 1, 2, 3 ]` (пустой `[]` допустим). */
  private parseArrayLiteral(): A.ArrayLiteralExpr {
    const open = this.expectPunct("[");
    const elements: A.Expr[] = [];
    if (!this.isPunct("]") && !this.atEof()) {
      elements.push(this.parseExpr());
      while (this.eatPunct(",")) {
        if (this.isPunct("]")) break; // trailing comma
        elements.push(this.parseExpr());
      }
    }
    const close = this.expectPunct("]");
    return { kind: "ArrayLiteralExpr", elements, span: join(open.span, close.span) };
  }

  private parseTernary(): A.TernaryExpression {
    const start = this.cur().span;
    this.pos++; // '?'
    this.expectPunct("(");
    const condition = this.parseExpr();
    this.expectPunct(",");
    const thenExpr = this.parseExpr();
    this.expectPunct(",");
    const elseExpr = this.parseExpr();
    const close = this.expectPunct(")");
    return {
      kind: "TernaryExpression",
      condition,
      thenExpr,
      elseExpr,
      span: join(start, close.span),
    };
  }

  private parseNew(): A.NewExpression {
    const start = this.startOf(this.expectKeyword("новый"));
    const typeName: string[] = [this.expectIdent().lexeme];
    while (this.isPunct(".")) {
      this.pos++;
      typeName.push(this.expectIdent().lexeme);
    }
    // Generic-аргументы типа: `Новый Массив<Число>()` (в `.bsl` стираются).
    let typeArgs: A.TypeExpr[] | undefined;
    if (this.isOperator("<")) {
      this.pos++;
      typeArgs = [this.parseTypeExpr()];
      while (this.eatPunct(",")) {
        typeArgs.push(this.parseTypeExpr());
      }
      this.expectOperator(">");
    }
    let args: A.Expr[] = [];
    let parens = false;
    if (this.isPunct("(")) {
      parens = true;
      args = this.parseArgList();
    }
    return {
      kind: "NewExpression",
      typeName,
      typeArgs,
      args,
      parens,
      spaceAfterComma: this.spaceAfterComma,
      commaSpaces: this.commaSpaces,
      span: join(start, this.tokens[this.pos - 1]!.span),
    };
  }
}

class ParseAbort extends Error {}

function join(a: Span, b: Span): Span {
  return { file: a.file, start: a.start, end: b.end };
}

function bin(operator: A.BinaryOperator, left: A.Expr, right: A.Expr): A.BinaryExpression {
  return { kind: "BinaryExpression", operator, left, right, span: join(left.span, right.span) };
}

function asLValue(e: A.Expr): A.LValue | null {
  if (e.kind === "NameExpression") return e;
  if (e.kind === "PropertyAccessExpression") return e;
  if (e.kind === "IndexAccessExpression") return e;
  return null;
}

function isLValue(e: A.Expr): e is A.LValue {
  return asLValue(e) !== null;
}

export function parse(file: string, source: string): ParseResult {
  // Комментарии — не грамматика: парсер их пропускает, но помнит по строкам,
  // чтобы вернуть в AST как `RawLine` (дословное сохранение исходника).
  const lexed = lex(file, source);
  const parser = new Parser(lexed.tokens, file, lexed.diagnostics, source);
  let fileNode: A.SourceFile;
  try {
    fileNode = parser.parseModule();
  } catch {
    fileNode = { kind: "SourceFile", file, items: [], span: { file, start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: 1, offset: 0 } } };
  }
  return { file: fileNode, diagnostics: lexed.diagnostics };
}

