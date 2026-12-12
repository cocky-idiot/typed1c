// Recursive descent parser for Typed BSL (.tsl), following spec v3 §3.

import type * as A from "../ast/nodes.js";
import type { Span } from "../ast/span.js";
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
  ) {}

  // ===== token helpers =====

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)]!;
  }

  private atEof(): boolean {
    return this.peek().type === "eof";
  }

  private cur(): Token {
    return this.peek();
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
    this.diagnostics.error(t.span, message, "E2001");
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
    while (!this.atEof()) {
      if (this.pos === lastPos) this.pos++;
      lastPos = this.pos;
      if (this.atEof()) break;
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
    const end = this.cur().span;
    return {
      kind: "SourceFile",
      file: this.file,
      items,
      span: this.joinSpan(this.startOf(startTok), end),
    };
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
    // Директива привязки платформенного типа: `#1c X = Y;`
    // В модулях 1С `#` — ещё и разметка областей (`#Область Имя`,
    // `#КонецОбласти`, `#Если …`), её пропускаем до конца строки.
    if (this.isPunct("#")) {
      const is1c = this.isPlatformTypeDirective();
      if (is1c) return this.parsePlatformTypeMap();
      const tok = this.cur();
      while (!this.atEof() && this.cur().span.start.line === tok.span.start.line) this.pos++;
      return { kind: "Directive", span: tok.span } as A.ModuleItem;
    }
    // Директивы препроцессора (`&НаСервере`, `&НаКлиенте`, `&НаСервереБезКонтекста`):
    // на `&` начинается и объявление свойства формы (`&Документ.Товары`) —
    // при построчной компиляции такие строки просто пропускаются.
    if (this.isPunct("&")) {
      const tok = this.cur();
      // Сначала сама директива (`&НаКлиенте`), затем — до конца строки.
      this.pos++;
      while (this.cur().type === "ident" || this.isPunct(".")) this.pos++;
      while (!this.atEof() && !this.atLineEndOf(tok)) this.pos++;
      return { kind: "Directive", span: tok.span } as A.ModuleItem;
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
    if (this.isStructKeyword()) {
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
    this.pos++; // `Структура`
    this.expectOperator("<");
    this.expectPunct("{");
    const fields: A.StructFieldType[] = [];
    if (!this.isPunct("}")) {
      fields.push(this.parseStructField());
      while (this.eatPunct(",")) {
        if (this.isPunct("}")) break; // trailing comma
        fields.push(this.parseStructField());
      }
    }
    this.expectPunct("}");
    this.expectOperator(">");
    return {
      kind: "StructType",
      fields,
      span: this.joinSpan(start, this.tokens[this.pos - 1]!.span),
    };
  }

  private parseStructField(): A.StructFieldType {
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
      const t = this.cur();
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
    if (this.isKeyword("тип")) {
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
    this.expectPunct(";");
    return { kind, span: this.joinSpan(start, this.tokens[this.pos - 1]!.span) } as A.Statement;
  }

  private parseLegacyVarDecl(): A.LegacyVarDecl {
    const start = this.startOf(this.expectKeyword("перем"));
    const names = [this.expectIdent().lexeme];
    while (this.eatPunct(",")) names.push(this.expectIdent().lexeme);
    this.expectPunct(";");
    return {
      kind: "LegacyVarDecl",
      names,
      span: this.joinSpan(start, this.tokens[this.pos - 1]!.span),
    };
  }

  private parseVarDeclOrAssignOrCall(): A.Statement {
    const startTok = this.cur();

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
      this.expectPunct(";");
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
      this.expectPunct(";");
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
    if (this.cur().type === "string" || this.cur().type === "number") {
      const arg = this.parseExpr();
      this.expectPunct(";");
      const callee: A.CallExpression = {
        kind: "CallExpression",
        callee: expr,
        args: [arg],
        span: this.joinSpan(startTok.span, this.tokens[this.pos - 1]!.span),
      };
      return { kind: "CallStatement", call: callee, span: callee.span };
    }
    this.expectPunct(";");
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
        // После закрытия вызова/индексации `=` — сравнение в условии
        // (`Если Не Метод(X) = Ложь Тогда`), не присваивание: lvalue вызова
        // в 1С нет.
        if (prev.type === "punct" && (prev.lexeme === "]" || prev.lexeme === ")")) return false;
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
    if (!this.isPunct(";")) value = this.parseExpr();
    this.expectPunct(";");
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
    if (!this.isPunct(")")) {
      // 1С допускает пропущенные аргументы: `Метод(, Значение)`.
      args.push(this.isPunct(",") ? this.emptyArgument() : this.parseArgument());
      while (this.eatPunct(",")) {
        args.push(this.isPunct(",") || this.isPunct(")") ? this.emptyArgument() : this.parseArgument());
      }
    }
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
    return { kind: "UndefinedLiteral", span: tok.span };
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

  /** `(params) [: Тип] => expr` */
  private parseLambda(): A.ArrowFunctionExpression {
    const start = this.cur().span;
    const params = this.parseParamList();
    let returnType: A.TypeExpr | null = null;
    if (this.eatPunct(":")) returnType = this.parseTypeExpr();
    this.expectOperator("=>");
    const body = this.parseExpr();
    return {
      kind: "ArrowFunctionExpression",
      params,
      returnType,
      body,
      span: this.joinSpan(start, body.span),
    };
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
    let args: A.Expr[] = [];
    if (this.isPunct("(")) args = this.parseArgList();
    return {
      kind: "NewExpression",
      typeName,
      args,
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
  const { tokens, diagnostics } = lex(file, source);
  const parser = new Parser(tokens, file, diagnostics);
  let fileNode: A.SourceFile;
  try {
    fileNode = parser.parseModule();
  } catch {
    fileNode = { kind: "SourceFile", file, items: [], span: { file, start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: 1, offset: 0 } } };
  }
  return { file: fileNode, diagnostics };
}
