// Emitter: Typed BSL AST -> clean .bsl source (type erasure) + LineMap.

import type * as A from "../ast/nodes.js";

export interface LineMapEntry {
  sourceLine: number;
  bslLine: number;
}

export interface EmitResult {
  bsl: string;
  lineMap: LineMapEntry[];
}

export interface EmitOptions {
  /** Emit tab indentation. */
  indent?: string;
  /** Emit a trailing newline (default true). */
  finalNewline?: boolean;
  /** Перевод строки: `\n` (по умолчанию) или `\r\n` (Windows-проекты). */
  eol?: "\n" | "\r\n";
}

class Emitter {
  private lines: string[] = [];
  private lineMap: LineMapEntry[] = [];
  private readonly indentUnit: string;
  /** Счётчик уникальных «временных» имён для развёртки функциональных методов. */
  private tempCounter = 0;
  /**
   * Функции, вынесенные из тел (вложенные): печатаются после модуля.
   * Имя — `<Внешняя>_<Вложенная>`.
   */
  private readonly hoisted: { fn: A.FunctionDecl | A.ProcedureDecl; name: string; depth: number }[] = [];
  private currentOuter = "";
  /** Вложенные функции: исходное имя → вынесенное (`Внешняя_Вложенная`). */
  private readonly hoistedNames = new Map<string, string>();
  /** Отображение имён захвата текущей вынесенной функции (`имя` → `Контекст.имя`). */
  private captureMap = new Map<string, string>();
  /** Захваченные переменные вынесенной функции при эмиссии (нижний регистр имён). */
  private captureStack: Map<string, string>[] = [];
  /** Захват вложенных функций по полному вынесенному имени (нижний регистр). */
  private readonly hoistedCaptures = new Map<string, { name: string; key: string }[]>();
  /** Вложенные функции, локальные для эмитируемого тела (нижний регистр). */
  private activeNestedRoutines = new Set<string>();

  private readonly eol: "\n" | "\r\n";

  constructor(options: EmitOptions = {}) {
    this.indentUnit = options.indent ?? "\t";
    this.eol = options.eol ?? "\n";
  }

  emit(file: A.SourceFile): EmitResult {
    for (const item of file.items) {
      this.emitLeadingLines(item, 0);
      this.emitModuleItem(item, 0);
      // Строки после элемента (`&НаСервере`, `/области`): пустые/комментарии.
      if (item.kind !== "FunctionDecl" && item.kind !== "ProcedureDecl") this.emitTrailingLines(item, 0);
    }
    // Вложенные функции выносятся на уровень модуля: платформа 1С не умеет
    // объявлять функцию внутри функции. Имя уникализировано внешним именем.
    let i = 0;
    while (i < this.hoisted.length) {
      const entry = this.hoisted[i]!;
      i++;
      if (this.lines.length > 0) this.lines.push("");
      if (entry.fn.kind === "FunctionDecl") this.emitFunctionNamed(entry.fn, entry.name, 0);
      else this.emitProcedureNamed(entry.fn, entry.name, 0);
    }
    const bsl = this.lines.join(this.eol) + this.eol;
    return { bsl, lineMap: this.lineMap };
  }

  private emitLine(text: string, sourceLine: number | null, depth: number, trailing?: string[]): void {
    const indent = this.indentUnit.repeat(depth);
    const suffix = trailing && trailing.length > 0 ? " " + trailing.join(" ") : "";
    this.lines.push(indent + text + suffix);
    if (sourceLine !== null) {
      const bslLine = this.lines.length;
      const last = this.lineMap[this.lineMap.length - 1];
      if (!last || last.bslLine !== bslLine) {
        this.lineMap.push({ sourceLine, bslLine });
      }
    }
  }

  /**
   * Пустые строки перед элементом/списанием (`leadingLines`) и после метода
   * (`trailingLines`) — дословное сохранение исходника.
   */
  private emitLeadingLines(item: A.ModuleItem, depth: number): void {
    for (const line of (item as { leadingLines?: string[] }).leadingLines ?? []) this.emitLine(line, null, depth);
  }

  private emitTrailingLines(item: A.ModuleItem, depth: number): void {
    for (const line of (item as { trailingLines?: string[] }).trailingLines ?? []) this.emitLine(line, null, depth);
  }

  private emitModuleItem(item: A.ModuleItem, depth: number): void {
    switch (item.kind) {
      case "TypeAliasDecl":
      case "PlatformTypeMap":
        return; // стирается полностью
      case "Directive":
        // Препроцессор и прочие директивы исходника — дословно.
        this.emitLine(item.text, item.span.start.line, 0);
        return;
      case "RawLine":
        // Пустая строка или комментарий на своей строке — дословно.
        this.emitLine(item.text, item.span.start.line, 0);
        return;
      case "FunctionDecl":
        return this.emitFunction(item, depth);
      case "ProcedureDecl":
        return this.emitProcedure(item, depth);
      default:
        return this.emitStatement(item, depth);
    }
  }

  private emitFunction(fn: A.FunctionDecl, depth: number): void {
    this.emitFunctionNamed(fn, fn.name, depth);
  }

  private emitProcedure(fn: A.ProcedureDecl, depth: number): void {
    this.emitProcedureNamed(fn, fn.name, depth);
  }

  private emitFunctionNamed(fn: A.FunctionDecl, name: string, depth: number): void {
    this.emitDirectives(fn.directives, depth);
    // Строки между директивой и заголовком (комментарий-описание метода).
    for (const c of fn.leadingComments ?? []) this.emitLine(c, null, depth);
    for (const line of fn.headerLines ?? []) this.emitLine(line, null, depth);
    const params = this.emitParamsWithContext(fn.params, fn.contextParam);
    const exportKw = fn.export ? " Экспорт" : "";
    const savedOuter = this.currentOuter;
    this.currentOuter = name;
    this.emitLine(`Функция ${name}(${params})${exportKw}`, fn.span.start.line, depth, fn.trailingComments);
    this.emitOwnLines(fn.ownLines, depth);
    this.withCaptures(fn, () => this.emitBody(fn.body, depth + 1));
    this.emitLine("КонецФункции", null, depth);
    this.emitTrailingLines(fn, depth);
    this.currentOuter = savedOuter;
  }

  private emitProcedureNamed(fn: A.ProcedureDecl, name: string, depth: number): void {
    this.emitDirectives(fn.directives, depth);
    for (const c of fn.leadingComments ?? []) this.emitLine(c, null, depth);
    for (const line of fn.headerLines ?? []) this.emitLine(line, null, depth);
    const params = this.emitParamsWithContext(fn.params, fn.contextParam);
    const exportKw = fn.export ? " Экспорт" : "";
    const savedOuter = this.currentOuter;
    this.currentOuter = name;
    this.emitLine(`Процедура ${name}(${params})${exportKw}`, fn.span.start.line, depth, fn.trailingComments);
    this.emitOwnLines(fn.ownLines, depth);
    this.withCaptures(fn, () => this.emitBody(fn.body, depth + 1));
    this.emitLine("КонецПроцедуры", null, depth);
    this.emitTrailingLines(fn, depth);
    this.currentOuter = savedOuter;
  }

  /**
   * Параметры вынесенной функции: собственные + скрытый параметр-контекст
   * последним (если есть захват).
   */
  private emitParamsWithContext(params: A.Param[], contextParam: string | undefined): string {
    const own = params.map((p) => this.emitParam(p));
    return (contextParam ? [...own, contextParam] : own).join(", ");
  }

  /**
   * Эмиссия тела вынесенной функции с подстановкой захваченных имён:
   * `ЕстьВБазе` → `Контекст.ЕстьВБазе`.
   */
  private withCaptures(
    fn: { captures?: { name: string; key: string }[]; contextParam?: string },
    run: () => void,
  ): void {
    const map = new Map<string, string>();
    if (fn.captures && fn.contextParam) {
      for (const c of fn.captures) map.set(c.name.toLowerCase(), `${fn.contextParam}.${c.key}`);
    }
    this.captureStack.push(map);
    const saved = this.captureMap;
    this.captureMap = map;
    try {
      run();
    } finally {
      this.captureMap = saved;
      this.captureStack.pop();
    }
  }

  /**
   * Контекст-выражение для вызова вложенной функции по имени (если у неё
   * зарегистрирован захват). Возвращается `Новый Структура("Имя", Имя)` —
   * с учётом поля контекста, если вызов сам внутри вынесенной функции.
   */
  private nestedCaptureContext(localName: string): string | null {
    const key = localName.toLowerCase();
    if (!this.activeNestedRoutines.has(key)) return null;
    const name = this.hoistedNames.get(key);
    if (!name) return null;
    const caps = this.hoistedCaptures.get(name.toLowerCase());
    if (!caps || caps.length === 0) return null;
    return this.contextFor(
      caps.map((c) => ({ name: this.captureMap.get(c.key) ?? c.name, key: c.key })),
    );
  }

  /** Ключ (полное имя вынесенной функции) зарегистрированной вложенной функции. */
  private hoistedNameKey(localKey: string): string | null {
    const name = this.hoistedNames.get(localKey);
    return name ? name.toLowerCase() : null;
  }

  /**
   * Выражение контекст-объекта для вызова: `Новый Структура("Порог", Порог)`
   * — захваченные переменные текущей области (по значению на момент вызова).
   */
  private contextFor(captures: { name: string; key: string }[]): string {
    // В 1С `Новый Структура("Ключ1, Ключ2", З1, З2)`: ключи — одна строка через запятую.
    const keys = JSON.stringify(captures.map((c) => c.key).join(", "));
    const vals = captures.map((c) => c.name).join(", ");
    return `Новый Структура(${keys}, ${vals})`;
  }

  /** Строки-комментарии внутри заголовка метода (`Функция П() // …`). */
  private emitOwnLines(lines: string[] | undefined, depth: number): void {
    for (const line of lines ?? []) this.emitLine(line, null, depth);
  }

  /** Директивы компилятора 1С (`&НаСервере`) — точно перед методом. */
  private emitDirectives(directives: string[] | undefined, depth: number): void {
    for (const d of directives ?? []) this.emitLine(d, null, depth);
  }

  private emitParam(p: A.Param): string {
    // Type annotation is erased; `Знач` и значение по умолчанию сохраняются.
    const byValue = p.byValue ? "Знач " : "";
    if (p.defaultValue) return `${byValue}${p.name} = ${this.emitExpr(p.defaultValue)}`;
    return `${byValue}${p.name}`;
  }

  private emitBody(body: A.Statement[], depth: number): void {
    // Сначала регистрируем вложенные функции ИМЕННО этого тела: ссылки в нём
    // должны эмититься уже вынесенными именами. Карта имён привязана к телу,
    // чтобы одинаковые имена в разных внешних функциях не «перетекали».
    const savedNames = new Map(this.hoistedNames);
    for (const s of body) {
      if (s.kind === "NestedRoutine") {
        const key = s.routine.name.toLowerCase();
        if (this.hoistedNames.has(key)) continue;
        const name = this.hoistedName(s.routine.name);
        this.hoistedNames.set(key, name);
        if (s.captures && s.contextParam) {
          s.routine.captures = s.captures;
          s.routine.contextParam = s.contextParam;
          this.hoistedCaptures.set(name.toLowerCase(), s.captures);
        }
        this.hoisted.push({ fn: s.routine, name, depth: 0 });
      }
    }
    // Внутри тела — вызовы вложенных функций, у которых есть захват, получают
    // контекст-объект последним аргументом.
    const routineKeys = new Set<string>();
    for (const s of body) {
      if (s.kind !== "NestedRoutine") continue;
      const key = s.routine.name.toLowerCase();
      if (this.hoistedNames.has(key)) routineKeys.add(key);
    }
    const savedNested = this.activeNestedRoutines;
    this.activeNestedRoutines = routineKeys;
    try {
      for (const s of body) {
        if (s.kind === "NestedRoutine") continue;
        this.emitStatement(s, depth);
      }
    } finally {
      this.activeNestedRoutines = savedNested;
      this.hoistedNames.clear();
      for (const [k, v] of savedNames) this.hoistedNames.set(k, v);
    }
  }


  /**
   * Содержит ли выражение литералы структуры/массива (`{…}`/`[…]`) — для них
   * нельзя просто `emitExpr`: в 1С нет таких литералов, их надо развернуть в
   * операторы.
   */
  private containsLiteral(e: A.Expr): boolean {
    if (e.kind === "CallExpression" && this.keysMethod(e)) return true;
    switch (e.kind) {
      case "StructLiteralExpr":
      case "ArrayLiteralExpr":
        return true;
      case "CallExpression":
        return this.containsLiteral(e.callee) || e.args.some((a) => this.containsLiteral(a));
      case "PropertyAccessExpression":
        return this.containsLiteral(e.object);
      case "IndexAccessExpression":
        return this.containsLiteral(e.object) || this.containsLiteral(e.index);
      case "NewExpression":
        return e.args.some((a) => this.containsLiteral(a));
      case "UnaryExpression":
        return this.containsLiteral(e.operand);
      case "BinaryExpression":
        return this.containsLiteral(e.left) || this.containsLiteral(e.right);
      case "TernaryExpression":
        return this.containsLiteral(e.condition) || this.containsLiteral(e.thenExpr) || this.containsLiteral(e.elseExpr);
      case "NullishExpression":
        return this.containsLiteral(e.left) || this.containsLiteral(e.right);
      case "ArrowFunctionExpression":
        return this.containsLiteral(e.body);
      default:
        return false;
    }
  }

  /**
   * Значение литерала в виде выражения BSL для уже созданной переменной
   * `target`: разворачивает `{…}` → `target = Новый Структура; target.Вставить(...)`,
   * `[…]` → `target = Новый Массив; target.Добавить(...)`. Вложенные литералы
   * получают собственные временные переменные. Возвращает `target`.
   */
  private emitLiteralToVar(lit: A.StructLiteralExpr | A.ArrayLiteralExpr, target: string, depth: number, sourceLine: number | null): void {
    if (lit.kind === "StructLiteralExpr") {
      this.emitLine(`${target} = Новый Структура;`, sourceLine, depth);
      for (const f of lit.fields) {
        const v = this.emitValueExpr(f.value, depth, null);
        this.emitLine(`${target}.Вставить(${JSON.stringify(f.name)}, ${v});`, null, depth);
      }
      return;
    }
    this.emitLine(`${target} = Новый Массив;`, sourceLine, depth);
    for (const el of lit.elements) {
      const v = this.emitValueExpr(el, depth, null);
      this.emitLine(`${target}.Добавить(${v});`, null, depth);
    }
  }

  /**
   * Выражение как текст BSL; если в нём есть литералы структуры/массива
   * (в т.ч. вложенные), они разворачиваются в операторы с временными
   * переменными ДО текущей строки. `depth`/`sourceLine` — куда вставить
   * разворот. Возвращает текст выражения.
   */
  private emitValueExpr(e: A.Expr, depth: number, sourceLine: number | null): string {
    // `С.Ключи()` в выражении → временная переменная (цикл до строки).
    if (e.kind === "CallExpression" && this.keysMethod(e)) {
      const tmp = this.nextTempName();
      this.emitKeysAssignment(tmp, e, sourceLine, depth);
      return tmp;
    }
    // Сам литерал → временная переменная (для `Возврат {…}` / `Ф({…})`).
    if (e.kind === "StructLiteralExpr" || e.kind === "ArrayLiteralExpr") {
      const tmp = this.nextTempName();
      this.emitLiteralToVar(e, tmp, depth, sourceLine);
      return tmp;
    }
    if (!this.containsLiteral(e)) return this.emitExpr(e);
    switch (e.kind) {
      case "CallExpression": {
        const callee = this.emitValueExpr(e.callee, depth, null);
        const args = e.args.map((a) => this.emitValueExpr(a, depth, null));
        return `${callee}(${args.join(", ")})`;
      }
      case "PropertyAccessExpression":
        return `${this.emitValueExpr(e.object, depth, null)}.${e.property}`;
      case "IndexAccessExpression":
        return `${this.emitValueExpr(e.object, depth, null)}[${this.emitValueExpr(e.index, depth, null)}]`;
      case "NewExpression": {
        const name = e.typeName.join(".");
        if (e.args.length === 0) return e.parens ? `Новый ${name}()` : `Новый ${name}`;
        const args = e.args.map((a) => this.emitValueExpr(a, depth, null));
        return `Новый ${name}(${args.join(", ")})`;
      }
      case "UnaryExpression": {
        const op = this.emitValueExpr(e.operand, depth, null);
        return e.operator === "Не" ? `Не ${op}` : `${e.operator}${op}`;
      }
      case "BinaryExpression":
        return `${this.emitValueExpr(e.left, depth, null)} ${e.operator} ${this.emitValueExpr(e.right, depth, null)}`;
      case "TernaryExpression":
        return `?(${this.emitValueExpr(e.condition, depth, null)}, ${this.emitValueExpr(e.thenExpr, depth, null)}, ${this.emitValueExpr(e.elseExpr, depth, null)})`;
      case "NullishExpression": {
        const l = this.emitValueExpr(e.left, depth, null);
        const r = this.emitValueExpr(e.right, depth, null);
        return `?(${l} = Неопределено, ${r}, ${l})`;
      }
      case "ArrowFunctionExpression":
        return `/* лямбда не поддерживается как значение */`;
      default:
        return this.emitExpr(e);
    }
  }

  /**
   * Присваивание/объявление, значение которого — литерал структуры/массива
   * (`Жопы = {…};`, `Х: Тип = […]`): разворот прямо в цель, без временной.
   */
  private emitLiteralAssignment(target: string, lit: A.StructLiteralExpr | A.ArrayLiteralExpr, sourceLine: number, depth: number): void {
    this.emitLiteralToVar(lit, target, depth, sourceLine);
  }

  private emitStatement(stmt: A.Statement, depth: number): void {
    switch (stmt.kind) {
      case "NestedRoutine":
        // Вынос вложенных функций делается в `emitBody` заранее; здесь —
        // на случай прямого вызова (например, из другого контекста).
        return;
      case "LocalTypeAlias":
        return; // тип стирается полностью
      case "Preprocessor":
        // `#Если … #КонецЕсли` внутри тела — дословно, как в исходнике.
        this.emitLine(stmt.text, stmt.span.start.line, depth);
        return;
      case "RawLine":
        // Пустая строка или комментарий — дословно (отступ уже в тексте).
        this.emitLine(stmt.text, stmt.span.start.line, 0);
        return;
      case "VarDeclStatement": {
        // Decision A: declaration without initializer is not emitted at all.
        if (stmt.init === null) return;
        if (this.emitFunctionalAssignment(stmt.name, stmt.init, stmt.span.start.line, depth)) return;
        if (stmt.init.kind === "CallExpression" && this.keysMethod(stmt.init)) {
          this.emitKeysAssignment(stmt.name, stmt.init, stmt.span.start.line, depth);
          return;
        }
        if (stmt.init.kind === "StructLiteralExpr" || stmt.init.kind === "ArrayLiteralExpr") {
          this.emitLiteralAssignment(stmt.name, stmt.init, stmt.span.start.line, depth);
          return;
        }
        if (this.containsLiteral(stmt.init)) {
          const v = this.emitValueExpr(stmt.init, depth, null);
          this.emitLine(`${stmt.name} = ${v};`, stmt.span.start.line, depth, stmt.trailingComments);
          return;
        }
        this.emitLine(`${stmt.name} = ${this.emitExpr(stmt.init)};`, stmt.span.start.line, depth, stmt.trailingComments);
        return;
      }
      case "AssignStatement":
        if (
          stmt.target.kind === "NameExpression" &&
          this.emitFunctionalAssignment(stmt.target.name, stmt.value, stmt.span.start.line, depth)
        ) {
          return;
        }
        if (
          stmt.target.kind === "NameExpression" &&
          stmt.value.kind === "CallExpression" &&
          this.keysMethod(stmt.value)
        ) {
          this.emitKeysAssignment(stmt.target.name, stmt.value, stmt.span.start.line, depth);
          return;
        }
        if (
          stmt.target.kind === "NameExpression" &&
          (stmt.value.kind === "StructLiteralExpr" || stmt.value.kind === "ArrayLiteralExpr")
        ) {
          this.emitLiteralAssignment(stmt.target.name, stmt.value, stmt.span.start.line, depth);
          return;
        }
        if (this.containsLiteral(stmt.value)) {
          const v = this.emitValueExpr(stmt.value, depth, stmt.span.start.line);
          this.emitLine(
            `${this.emitLValue(stmt.target)} = ${v};`,
            stmt.span.start.line,
            depth,
            stmt.trailingComments,
          );
          return;
        }
        this.emitLine(
          `${this.emitLValue(stmt.target)} = ${this.emitExpr(stmt.value)};`,
          stmt.span.start.line,
          depth,
          stmt.trailingComments,
        );
        return;
      case "LegacyVarDecl":
        this.emitLine(`Перем ${stmt.names.join(", ")};`, stmt.span.start.line, depth, stmt.trailingComments);
        return;
      case "BreakStatement":
        this.emitLine("Прервать;", stmt.span.start.line, depth);
        return;
      case "ContinueStatement":
        this.emitLine("Продолжить;", stmt.span.start.line, depth);
        return;
      case "IfStatement":
        return this.emitIf(stmt, depth);
      case "WhileStatement":
        this.emitLine(`Пока ${this.emitExpr(stmt.condition)} Цикл`, stmt.span.start.line, depth);
        this.emitBody(stmt.body, depth + 1);
        this.emitLine("КонецЦикла;", null, depth);
        return;
      case "ForStatement":
        this.emitLine(
          `Для ${stmt.variable} = ${this.emitExpr(stmt.from)} По ${this.emitExpr(stmt.to)} Цикл`,
          stmt.span.start.line,
          depth,
        );
        this.emitBody(stmt.body, depth + 1);
        this.emitLine("КонецЦикла;", null, depth);
        return;
      case "ForEachStatement":
        this.emitLine(
          `Для Каждого ${stmt.variable} Из ${this.emitExpr(stmt.collection)} Цикл`,
          stmt.span.start.line,
          depth,
        );
        this.emitBody(stmt.body, depth + 1);
        this.emitLine("КонецЦикла;", null, depth);
        return;
      case "ReturnStatement": {
        if (stmt.value && stmt.value.kind === "CallExpression" && this.functionalMethod(stmt.value)) {
          // `Возврат X.Свернуть(Ф, Н)` разворачивается в цикл с временной
          // переменной, затем `Возврат <временная>`.
          const tmp = this.nextTempName();
          this.emitFunctionalAssignment(tmp, stmt.value, stmt.span.start.line, depth);
          this.emitLine(`Возврат ${tmp};`, null, depth);
          return;
        }
        if (stmt.value && stmt.value.kind === "CallExpression" && this.keysMethod(stmt.value)) {
          const tmp = this.nextTempName();
          this.emitKeysAssignment(tmp, stmt.value, stmt.span.start.line, depth);
          this.emitLine(`Возврат ${tmp};`, null, depth);
          return;
        }
        if (stmt.value && this.containsLiteral(stmt.value)) {
          const v = this.emitValueExpr(stmt.value, depth, stmt.span.start.line);
          this.emitLine(`Возврат ${v};`, stmt.span.start.line, depth);
          return;
        }
        this.emitLine(
          stmt.value ? `Возврат ${this.emitExpr(stmt.value)};` : "Возврат;",
          stmt.span.start.line,
          depth,
        );
        return;
      }
      case "TryStatement":
        this.emitLine("Попытка", stmt.span.start.line, depth);
        this.emitBody(stmt.tryBody, depth + 1);
        this.emitLine("Исключение", null, depth);
        this.emitBody(stmt.catchBody, depth + 1);
        this.emitLine("КонецПопытки;", null, depth);
        return;
      case "CallStatement": {
        // `М.Сортировать(compareFn);` — вызов ради эффекта: сортировка идёт
        // в новый массив, исходный не меняется, результат не нужен.
        // Разворачиваем в отдельную переменную и не печатаем вызов (в 1С
        // у Массива метода `Сортировать` нет).
        if (stmt.call.kind === "CallExpression" && this.functionalMethod(stmt.call)?.method === "сортировать") {
          const tmp = this.nextTempName();
          this.emitFunctionalAssignment(tmp, stmt.call, stmt.span.start.line, depth);
          return;
        }
        if (this.containsLiteral(stmt.call)) {
          const v = this.emitValueExpr(stmt.call, depth, stmt.span.start.line);
          this.emitLine(`${v};`, stmt.span.start.line, depth);
          return;
        }
        this.emitLine(`${this.emitExpr(stmt.call)};`, stmt.span.start.line, depth);
        return;
      }
    }
  }

  /** Имя метода-шага, если вызов — `Коллекция.Отобразить/Отфильтровать/Свернуть`. */
  private functionalMethod(call: A.CallExpression): { method: string; collection: A.Expr; fn: A.Expr; init?: A.Expr } | null {
    if (call.callee.kind !== "PropertyAccessExpression") return null;
    const raw = call.callee.property.toLowerCase();
    // Русские имена и англоязычные алиасы.
    const method =
      raw === "map" ? "отобразить" : raw === "filter" ? "отфильтровать" : raw === "reduce" ? "свернуть" : raw === "sort" ? "сортировать" : raw;
    if (method !== "отобразить" && method !== "отфильтровать" && method !== "свернуть" && method !== "сортировать") return null;
    if (call.args.length === 0) return null;
    const fn = call.args[0]!;
    // Аргумент-функция: имя функции либо безымянная стрелочная (лямбда).
    // (У `ТаблицаЗначений.Сортировать("Колонка")` аргумент — строка, это
    // настоящий метод платформы — не наш разворот.)
    if (fn.kind !== "NameExpression" && fn.kind !== "ArrowFunctionExpression") return null;
    if (method === "свернуть") {
      if (call.args.length !== 2) return null;
      return { method, collection: call.callee.object, fn, init: call.args[1]! };
    }
    if (call.args.length !== 1) return null;
    return { method, collection: call.callee.object, fn };
  }

  /**
   * Разворачивает `X = Коллекция.Отобразить(Ф)`, `…Отфильтровать(П)` и
   * `…Свернуть(Ф, Нач)` в цикл с прямым вызовом. Возвращает true, если
   * присваивание развёрнуто (тогда обычный эмит не нужен).
   */
  private emitFunctionalAssignment(
    target: string,
    value: A.Expr,
    sourceLine: number,
    depth: number,
  ): boolean {
    if (value.kind !== "CallExpression") return false;
    const fm = this.functionalMethod(value);
    if (!fm) return false;
    // Приёмник может быть цепочкой (`xs.map(...).reduce(...)`): если это тоже
    // функциональный метод, сначала разворачиваем его во временную переменную.
    const collection = this.emitCollectionOperand(fm.collection, depth);
    // Шаг может быть лямбдой: её тело подставляется прямо в развёртку.
    const lambda = fm.fn.kind === "ArrowFunctionExpression" ? fm.fn : null;
    // Для вложенной функции с захватом `emitExpr` уже подставляет контекст
    // (`__Ф(…, Новый Структура(…))`), поэтому `callStep` не должен дописывать
    // его второй раз: запоминаем только простое имя.
    const fnName = lambda ? "" : fm.fn.kind === "NameExpression"
      ? (this.hoistedNames.get(fm.fn.name.toLowerCase()) ?? fm.fn.name)
      : this.emitExpr(fm.fn);

    if (fm.method === "сортировать") {
      this.emitSortInto(target, collection, lambda, fnName, sourceLine, depth);
      return true;
    }
    const item = this.nextTempName();

    if (fm.method === "свернуть") {
      this.emitLine(`${target} = ${this.emitExpr(fm.init!)};`, sourceLine, depth);
      // `target` уже инициализирован начальным значением.
      this.emitLine(`Для Каждого ${item} Из ${collection} Цикл`, null, depth);
      this.emitLine(`${target} = ${this.callStep(lambda, fnName, [target, item])};`, null, depth + 1);
      this.emitLine("КонецЦикла;", null, depth);
      return true;
    }

    this.emitLine(`${target} = Новый Массив;`, sourceLine, depth);
    this.emitLine(`Для Каждого ${item} Из ${collection} Цикл`, null, depth);
    if (fm.method === "отобразить") {
      this.emitLine(`${target}.Добавить(${this.callStep(lambda, fnName, [item])});`, null, depth + 1);
    } else {
      this.emitLine(`Если ${this.callStep(lambda, fnName, [item])} Тогда`, null, depth + 1);
      this.emitLine(`${target}.Добавить(${item});`, null, depth + 2);
      this.emitLine("КонецЕсли;", null, depth + 1);
    }
    this.emitLine("КонецЦикла;", null, depth);
    return true;
  }

  /**
   * Разворот `М.Сортировать(compareFn)` (сахар Typed BSL, в 1С у Массива
   * метода нет) — стабильная сортировка **слиянием снизу** в **новый**
   * массив (`target`), без рекурсии: O(n log n) сравнений.
   *
   *   target = Новый Массив;
   *   Для _i = 0 По М.Количество() - 1 Цикл
   *     target.Добавить(М.Получить(_i));
   *   КонецЦикла;
   *   _buf = Новый Массив; Для _i = 0 По … _buf.Добавить(Неопределено);
   *   _w = 1;
   *   Пока _w < target.Количество() Цикл
   *     _l = 0;
   *     Пока _l < target.Количество() Цикл
   *       _m = Мин(_l + _w, …); _r = Мин(_l + 2*_w, …);
   *       // слияние target[_l.._m) и target[_m.._r) в _buf
   *       _i = _l; _j = _m; _k = _l;
   *       Пока _i < _m И _j < _r Цикл
   *         Если <cmp>(target.Получить(_i), target.Получить(_j)) <= 0 Тогда
   *           _buf.Установить(_k, target.Получить(_i)); _i = _i + 1;
   *         Иначе
   *           _buf.Установить(_k, target.Получить(_j)); _j = _j + 1;
   *         КонецЕсли;
   *         _k = _k + 1;
   *       КонецЦикла;
   *       Пока _i < _m Цикл _buf.Установить(_k, target.Получить(_i)); _i = _i + 1; _k = _k + 1; КонецЦикла;
   *       Пока _j < _r Цикл _buf.Установить(_k, target.Получить(_j)); _j = _j + 1; _k = _k + 1; КонецЦикла;
   *       _l = _r;
   *     КонецЦикла;
   *     // обменять target и _buf
   *     _t = target; target = _buf; _buf = _t;
   *     _w = _w * 2;
   *   КонецЦикла;
   *
   * При равенстве (`<= 0`) берётся левый элемент — сортировка стабильна.
   * Исходный массив не изменяется.
   */
  private emitSortInto(
    target: string,
    collection: string,
    lambda: A.ArrowFunctionExpression | null,
    fnName: string,
    sourceLine: number,
    depth: number,
  ): void {
    const arr = target;
    const buf = this.nextTempName();
    const w = this.nextTempName();
    const l = this.nextTempName();
    const m = this.nextTempName();
    const r = this.nextTempName();
    const i = this.nextTempName();
    const j = this.nextTempName();
    const k = this.nextTempName();
    const t = this.nextTempName();
    const cmp = (a: string, b: string): string => this.callStep(lambda, fnName, [a, b]);

    this.emitLine(`${arr} = Новый Массив;`, sourceLine, depth);
    this.emitLine(`Для ${i} = 0 По ${collection}.Количество() - 1 Цикл`, null, depth);
    this.emitLine(`${arr}.Добавить(${collection}.Получить(${i}));`, null, depth + 1);
    this.emitLine("КонецЦикла;", null, depth);
    this.emitLine(`${buf} = Новый Массив;`, null, depth);
    this.emitLine(`Для ${i} = 0 По ${arr}.Количество() - 1 Цикл`, null, depth);
    this.emitLine(`${buf}.Добавить(Неопределено);`, null, depth + 1);
    this.emitLine("КонецЦикла;", null, depth);
    this.emitLine(`${w} = 1;`, null, depth);
    this.emitLine(`Пока ${w} < ${arr}.Количество() Цикл`, null, depth);
    this.emitLine(`${l} = 0;`, null, depth + 1);
    this.emitLine(`Пока ${l} < ${arr}.Количество() Цикл`, null, depth + 1);
    this.emitLine(`${m} = Мин(${l} + ${w}, ${arr}.Количество());`, null, depth + 2);
    this.emitLine(`${r} = Мин(${l} + 2 * ${w}, ${arr}.Количество());`, null, depth + 2);
    this.emitLine(`${i} = ${l};`, null, depth + 2);
    this.emitLine(`${j} = ${m};`, null, depth + 2);
    this.emitLine(`${k} = ${l};`, null, depth + 2);
    this.emitLine(`Пока ${i} < ${m} И ${j} < ${r} Цикл`, null, depth + 2);
    this.emitLine(
      `Если ${cmp(`${arr}.Получить(${i})`, `${arr}.Получить(${j})`)} <= 0 Тогда`,
      null,
      depth + 3,
    );
    this.emitLine(`${buf}.Установить(${k}, ${arr}.Получить(${i}));`, null, depth + 4);
    this.emitLine(`${i} = ${i} + 1;`, null, depth + 4);
    this.emitLine("Иначе", null, depth + 3);
    this.emitLine(`${buf}.Установить(${k}, ${arr}.Получить(${j}));`, null, depth + 4);
    this.emitLine(`${j} = ${j} + 1;`, null, depth + 4);
    this.emitLine("КонецЕсли;", null, depth + 3);
    this.emitLine(`${k} = ${k} + 1;`, null, depth + 3);
    this.emitLine("КонецЦикла;", null, depth + 2);
    this.emitLine(`Пока ${i} < ${m} Цикл`, null, depth + 2);
    this.emitLine(`${buf}.Установить(${k}, ${arr}.Получить(${i}));`, null, depth + 3);
    this.emitLine(`${i} = ${i} + 1;`, null, depth + 3);
    this.emitLine(`${k} = ${k} + 1;`, null, depth + 3);
    this.emitLine("КонецЦикла;", null, depth + 2);
    this.emitLine(`Пока ${j} < ${r} Цикл`, null, depth + 2);
    this.emitLine(`${buf}.Установить(${k}, ${arr}.Получить(${j}));`, null, depth + 3);
    this.emitLine(`${j} = ${j} + 1;`, null, depth + 3);
    this.emitLine(`${k} = ${k} + 1;`, null, depth + 3);
    this.emitLine("КонецЦикла;", null, depth + 2);
    this.emitLine(`${l} = ${r};`, null, depth + 2);
    this.emitLine("КонецЦикла;", null, depth + 1);
    this.emitLine(`${t} = ${arr}; ${arr} = ${buf}; ${buf} = ${t};`, null, depth + 1);
    this.emitLine(`${w} = ${w} * 2;`, null, depth + 1);
    this.emitLine("КонецЦикла;", null, depth);
  }

  /**
   * `С.Ключи()` (сахар Typed BSL; в 1С метода нет): вернуть приёмник, если
   * вызов — `Объект.Ключи()` без аргументов (для Структуры и Соответствия).
   */
  private keysMethod(call: A.CallExpression): { collection: A.Expr } | null {
    if (call.callee.kind !== "PropertyAccessExpression") return null;
    if (call.callee.property.toLowerCase() !== "ключи") return null;
    if (call.args.length !== 0) return null;
    return { collection: call.callee.object };
  }

  /**
   * Разворот `цель = Объект.Ключи()` в цикл с временной переменной:
   *   цель = Новый Массив;
   *   Для Каждого _tmp Из Объект Цикл
   *     цель.Добавить(_tmp.Ключ);
   *   КонецЦикла;
   */
  private emitKeysAssignment(target: string, call: A.CallExpression, sourceLine: number | null, depth: number): void {
    const km = this.keysMethod(call);
    if (!km) return;
    const collection = this.emitCollectionOperand(km.collection, depth);
    const item = this.nextTempName();
    this.emitLine(`${target} = Новый Массив;`, sourceLine, depth);
    this.emitLine(`Для Каждого ${item} Из ${collection} Цикл`, null, depth);
    this.emitLine(`${target}.Добавить(${item}.Ключ);`, null, depth + 1);
    this.emitLine("КонецЦикла;", null, depth);
  }

  /**
   * Имя вынесенной вложенной функции: `__<Внешняя>_<Вложенная>`.
   * Двойное подчёркивание отделяет служебные имена от пользовательских.
   */
  private hoistedName(localName: string): string {
    const base = this.currentOuter ? `__${this.currentOuter}_${localName}` : localName;
    const taken = new Set(this.hoisted.map((h) => h.name.toLowerCase()));
    let candidate = base;
    let n = 2;
    while (taken.has(candidate.toLowerCase())) {
      candidate = `${base}_${n}`;
      n++;
    }
    return candidate;
  }

  /**
   * Вызов шага: для именованной функции — `Ф(a, b)`; для лямбды тело
   * подставляется с заменой параметров на фактические аргументы.
   */
  private callStep(
    lambda: A.ArrowFunctionExpression | null,
    fnName: string,
    args: string[],
  ): string {
    if (!lambda) {
      // Именованная вложенная функция с захватом (имя уже вынесенное):
      // контекст-объект последним аргументом.
      const caps = this.hoistedCaptures.get(fnName.toLowerCase());
      if (caps && caps.length > 0) {
        const ctx = this.contextFor(
          caps.map((c) => ({ name: this.captureMap.get(c.key) ?? c.name, key: c.key })),
        );
        return `${fnName}(${[...args, ctx].join(", ")})`;
      }
      return `${fnName}(${args.join(", ")})`;
    }
    // Лямбда с захватом внешних переменных выносится во вложенную функцию
    // со скрытым параметром-контекстом (контекст-объект): тело с захваченными
    // именами inline-подстановкой не вставить.
    if (lambda.captures && lambda.captures.length > 0) {
      const name = this.hoistLambda(lambda);
      return `${name}(${this.callArgsWithContext(lambda, args)})`;
    }
    if (lambda.block) return `${this.hoistBlockLambda(lambda)}(${args.join(", ")})`;
    return this.substituteLambda(lambda, args);
  }

  /** Аргументы вызова лямбды с контекст-объектом последним параметром. */
  private callArgsWithContext(lambda: A.ArrowFunctionExpression, args: string[]): string {
    const captures = (lambda.captures ?? []).map((c) => ({
      key: c.key,
      name: this.captureMap.get(c.name.toLowerCase()) ?? c.name,
    }));
    return [...args, this.contextFor(captures)].join(", ");
  }

  /**
   * Вынос лямбды (с захватом внешних переменных) во вложенную функцию
   * `__<Внешняя>_Лямбда[_N]`: тело-выражение становится `Возврат <expr>`,
   * тело-блок печатается как есть; захваченные имена заменяются на поля
   * контекст-объекта (`Контекст.Имя`).
   */
  private hoistLambda(lambda: A.ArrowFunctionExpression): string {
    const known = lambda.hoistedName;
    if (known && this.hoisted.some((h) => h.name === known)) return known;
    const base = this.currentOuter ? `__${this.currentOuter}_Лямбда` : "Лямбда";
    const taken = new Set(this.hoisted.map((h) => h.name.toLowerCase()));
    let name = base;
    let n = 2;
    while (taken.has(name.toLowerCase())) {
      name = `${base}_${n}`;
      n++;
    }
    const body: A.Statement[] = lambda.block
      ? lambda.block
      : [{ kind: "ReturnStatement", value: lambda.body, span: lambda.body.span } as A.ReturnStatement];
    const fn: A.FunctionDecl = {
      kind: "FunctionDecl",
      name,
      typeParams: [],
      params: lambda.params,
      returnType: null,
      export: false,
      body,
      span: lambda.span,
      captures: lambda.captures,
      contextParam: lambda.contextParam,
    };
    this.hoisted.push({ fn, name, depth: 0 });
    lambda.hoistedName = name;
    return name;
  }

  /**
   * Блочная лямбда (`(a, b) => { …; Возврат X; }`): inline-подстановкой
   * операторы в выражение не вставить — выносим её во вложенную функцию
   * (`__<Внешняя>_Лямбда_N`) и вызываем по имени. Тело блока эмитится тем же
   * `emitBody`, что и обычные функции.
   */
  private readonly blockLambdas = new Map<A.ArrowFunctionExpression, string>();
  private hoistBlockLambda(lambda: A.ArrowFunctionExpression): string {
    const known = this.blockLambdas.get(lambda);
    if (known) return known;
    const base = this.currentOuter ? `__${this.currentOuter}_Лямбда` : "Лямбда";
    const taken = new Set(this.hoisted.map((h) => h.name.toLowerCase()));
    let name = base;
    let n = 2;
    while (taken.has(name.toLowerCase())) {
      name = `${base}_${n}`;
      n++;
    }
    const fn: A.FunctionDecl = {
      kind: "FunctionDecl",
      name,
      typeParams: [],
      params: lambda.params,
      returnType: null,
      export: false,
      body: lambda.block ?? [],
      span: lambda.span,
      captures: lambda.captures,
      contextParam: lambda.contextParam,
    };
    this.hoisted.push({ fn, name, depth: 0 });
    this.blockLambdas.set(lambda, name);
    return name;
  }

  /** Подставляет аргументы в тело лямбды (текстовая замена по параметрам). */
  private substituteLambda(lambda: A.ArrowFunctionExpression, args: string[]): string {
    const renames = new Map<string, string>();
    lambda.params.forEach((p, i) => renames.set(p.name.toLowerCase(), args[i] ?? ""));
    return this.emitExprWithRenames(lambda.body, renames);
  }

  /** `emitExpr` с переименованием листовых NameExpression. */
  private emitExprWithRenames(e: A.Expr, renames: Map<string, string>): string {
    if (e.kind === "NameExpression") {
      const r = renames.get(e.name.toLowerCase());
      return r ?? this.emitExpr(e);
    }
    if (e.kind === "BinaryExpression") {
      return `${this.emitExprWithRenames(e.left, renames)} ${e.operator} ${this.emitExprWithRenames(e.right, renames)}`;
    }
    if (e.kind === "UnaryExpression") {
      return e.operator === "Не"
        ? `Не ${this.emitExprWithRenames(e.operand, renames)}`
        : `${e.operator}${this.emitExprWithRenames(e.operand, renames)}`;
    }
    if (e.kind === "TernaryExpression") {
      return `?(${this.emitExprWithRenames(e.condition, renames)}, ${this.emitExprWithRenames(e.thenExpr, renames)}, ${this.emitExprWithRenames(e.elseExpr, renames)})`;
    }
    if (e.kind === "NullishExpression") {
      const l = this.emitExprWithRenames(e.left, renames);
      return `?(${l} = Неопределено, ${this.emitExprWithRenames(e.right, renames)}, ${l})`;
    }
    if (e.kind === "CallExpression") {
      // Вызов вложенной функции с захватом внутри inline-подстановки лямбды:
      // контекст-объект последним аргументом (как в `emitExpr`).
      if (e.callee.kind === "NameExpression" && !renames.has(e.callee.name.toLowerCase())) {
        const ctx = this.nestedCaptureContext(e.callee.name);
        if (ctx) {
          const args = e.args.map((a) => this.emitExprWithRenames(a, renames));
          args.push(ctx);
          return `${this.hoistedNames.get(e.callee.name.toLowerCase()) ?? e.callee.name}(${args.join(", ")})`;
        }
      }
      const args = e.args.map((a) => this.emitExprWithRenames(a, renames)).join(", ");
      return `${this.emitExprWithRenames(e.callee, renames)}(${args})`;
    }
    if (e.kind === "PropertyAccessExpression") {
      return `${this.emitExprWithRenames(e.object, renames)}.${e.property}`;
    }
    if (e.kind === "IndexAccessExpression") {
      return `${this.emitExprWithRenames(e.object, renames)}[${this.emitExprWithRenames(e.index, renames)}]`;
    }
    return this.emitExpr(e);
  }

  /**
   * Выражение-приёмник для `Для Каждого … Из`. Если это вложенный
   * функциональный вызов (`xs.map(...)`), он разворачивается во временную
   * переменную отдельным циклом до внешнего.
   */
  private emitCollectionOperand(expr: A.Expr, depth: number): string {
    if (expr.kind !== "CallExpression" || !this.functionalMethod(expr)) {
      return this.emitExpr(expr);
    }
    const tmp = this.nextTempName();
    this.emitFunctionalAssignment(tmp, expr, 0, depth);
    return tmp;
  }

  private nextTempName(): string {
    this.tempCounter += 1;
    return `_tsl_${this.tempCounter}`;
  }

  private emitIf(stmt: A.IfStatement, depth: number): void {
    stmt.branches.forEach((branch, i) => {
      const kw = i === 0 ? "Если" : "ИначеЕсли";
      const line = i === 0 ? stmt.span.start.line : branch.condition.span.start.line;
      this.emitLine(`${kw} ${this.emitExpr(branch.condition)} Тогда`, line, depth);
      this.emitBody(branch.body, depth + 1);
    });
    if (stmt.elseBody) {
      this.emitLine("Иначе", null, depth);
      this.emitBody(stmt.elseBody, depth + 1);
    }
    this.emitLine("КонецЕсли;", null, depth);
  }

  /**
   * Аргументы вызова: `, ` или `,` — как в исходнике (особенно знак
   * пропущенного аргумента `Метод(, X)`).
   */
  private emitArgs(args: A.Expr[], spaces: boolean[] | undefined, fallback: boolean | undefined): string {
    // Пропущенный аргумент (`Метод(, X)`) — пустая позиция между запятыми.
    let res = "";
    for (let i = 0; i < args.length; i++) {
      if (i > 0) res += (spaces?.[i - 1] ?? (fallback !== false)) ? ", " : ",";
      const a = args[i]!;
      if (a.kind === "UndefinedLiteral" && a.emptyArg) continue;
      res += this.emitExpr(a);
    }
    return res;
  }

  private emitLValue(lv: A.LValue): string {
    return this.emitExpr(lv);
  }

  private emitExpr(e: A.Expr): string {
    switch (e.kind) {
      case "NumberLiteral":
        return e.raw;
      case "StringLiteral":
        return e.raw;
      case "DateLiteral":
        return e.raw;
      case "BooleanLiteral":
        return e.value ? "Истина" : "Ложь";
      case "NullLiteral":
        return "NULL";
      case "NameExpression": {
        // Захваченная переменная внутри вынесенной функции — поле контекста.
        const cap = this.captureMap.get(e.name.toLowerCase());
        if (cap) return cap;
        // Ссылка на вложенную функцию заменяется её вынесенным именем.
        return this.hoistedNames.get(e.name.toLowerCase()) ?? e.name;
      }
      case "PropertyAccessExpression":
        return `${this.emitExpr(e.object)}.${e.property}`;
      case "IndexAccessExpression":
        return `${this.emitExpr(e.object)}[${this.emitExpr(e.index)}]`;
      case "CallExpression": {
        // Вызов вложенной функции с захватом: последним аргументом — контекст-объект.
        if (e.callee.kind === "NameExpression") {
          const ctx = this.nestedCaptureContext(e.callee.name);
          if (ctx) {
            const args = e.args.map((a) => this.emitExpr(a));
            args.push(ctx);
            return `${this.hoistedNames.get(e.callee.name.toLowerCase()) ?? e.callee.name}(${args.join(", ")})`;
          }
        }
        return `${this.emitExpr(e.callee)}(${this.emitArgs(e.args, e.commaSpaces, e.spaceAfterComma)})`;
      }
      case "NewExpression": {
        const name = e.typeName.join(".");
        if (e.args.length === 0) return e.parens ? `Новый ${name}()` : `Новый ${name}`;
        return `Новый ${name}(${this.emitArgs(e.args, e.commaSpaces, e.spaceAfterComma)})`;
      }
      case "UndefinedLiteral":
        // Как значение `Неопределено` — `Неопределено`.
        return "Неопределено";
      case "UnaryExpression": {
        // `Не` is word-like; +/- attach without space.
        if (e.operator === "Не") return `Не ${this.emitExpr(e.operand)}`;
        return `${e.operator}${this.emitExpr(e.operand)}`;
      }
      case "BinaryExpression":
        return `${this.emitExpr(e.left)} ${e.operator} ${this.emitExpr(e.right)}`;
      case "TernaryExpression":
        return `?(${this.emitExpr(e.condition)}, ${this.emitExpr(e.thenExpr)}, ${this.emitExpr(e.elseExpr)})`;
      case "ArrowFunctionExpression":
        // Лямбда вне функционального метода как значение не понижается
        // (TODO(lambdas)). В развёртке `Свернуть/Отобразить` сюда не попадаем:
        // тело подставляется через substituteLambda.
        return `/* лямбда не поддерживается как значение */`;
      case "NullishExpression": {
        // `A ?? B` → `?(A = Неопределено, B, A)`. Выражения понижаются
        // безопасно: в BSL `A` вычисляется повторно, как и в тернарнике.
        return `?(${this.emitExpr(e.left)} = Неопределено, ${this.emitExpr(e.right)}, ${this.emitExpr(e.left)})`;
      }
      case "StructLiteralExpr":
      case "ArrayLiteralExpr":
        // Сюда попадать не должно: литералы разворачиваются в операторы в
        // emitValueExpr/emitLiteralAssignment (в 1С такого литерала нет).
        return "/* литерал структуры/массива */";
    }
  }
}

export function emit(file: A.SourceFile, options: EmitOptions = {}): EmitResult {
  return new Emitter(options).emit(file);
}
