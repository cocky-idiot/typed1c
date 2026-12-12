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

  constructor(options: EmitOptions = {}) {
    this.indentUnit = options.indent ?? "\t";
  }

  emit(file: A.SourceFile): EmitResult {
    for (const item of file.items) {
      this.emitModuleItem(item, 0);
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
    const bsl = this.lines.join("\n") + "\n";
    return { bsl, lineMap: this.lineMap };
  }

  private emitLine(text: string, sourceLine: number | null, depth: number): void {
    const indent = this.indentUnit.repeat(depth);
    this.lines.push(indent + text);
    if (sourceLine !== null) {
      const bslLine = this.lines.length;
      const last = this.lineMap[this.lineMap.length - 1];
      if (!last || last.bslLine !== bslLine) {
        this.lineMap.push({ sourceLine, bslLine });
      }
    }
  }

  private emitModuleItem(item: A.ModuleItem, depth: number): void {
    switch (item.kind) {
      case "TypeAliasDecl":
      case "PlatformTypeMap":
        return; // стирается полностью
      case "Directive":
        return; // строка-директива не участвует в генерации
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
    const params = fn.params.map((p) => this.emitParam(p)).join(", ");
    const exportKw = fn.export ? " Экспорт" : "";
    const savedOuter = this.currentOuter;
    this.currentOuter = name;
    this.emitLine(`Функция ${name}(${params})${exportKw}`, fn.span.start.line, depth);
    this.emitBody(fn.body, depth + 1);
    this.emitLine("КонецФункции", null, depth);
    this.currentOuter = savedOuter;
  }

  private emitProcedureNamed(fn: A.ProcedureDecl, name: string, depth: number): void {
    const params = fn.params.map((p) => this.emitParam(p)).join(", ");
    const exportKw = fn.export ? " Экспорт" : "";
    const savedOuter = this.currentOuter;
    this.currentOuter = name;
    this.emitLine(`Процедура ${name}(${params})${exportKw}`, fn.span.start.line, depth);
    this.emitBody(fn.body, depth + 1);
    this.emitLine("КонецПроцедуры", null, depth);
    this.currentOuter = savedOuter;
  }

  private emitParam(p: A.Param): string {
    // Type annotation is erased; default value survives.
    if (p.defaultValue) return `${p.name} = ${this.emitExpr(p.defaultValue)}`;
    return p.name;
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
        this.hoisted.push({ fn: s.routine, name, depth: 0 });
      }
    }
    for (const s of body) {
      if (s.kind === "NestedRoutine") continue;
      this.emitStatement(s, depth);
    }
    this.hoistedNames.clear();
    for (const [k, v] of savedNames) this.hoistedNames.set(k, v);
  }

  private emitStatement(stmt: A.Statement, depth: number): void {
    switch (stmt.kind) {
      case "NestedRoutine":
        // Вынос вложенных функций делается в `emitBody` заранее; здесь —
        // на случай прямого вызова (например, из другого контекста).
        return;
      case "LocalTypeAlias":
        return; // тип стирается полностью
      case "VarDeclStatement": {
        // Decision A: declaration without initializer is not emitted at all.
        if (stmt.init === null) return;
        if (this.emitFunctionalAssignment(stmt.name, stmt.init, stmt.span.start.line, depth)) return;
        this.emitLine(`${stmt.name} = ${this.emitExpr(stmt.init)};`, stmt.span.start.line, depth);
        return;
      }
      case "AssignStatement":
        if (
          stmt.target.kind === "NameExpression" &&
          this.emitFunctionalAssignment(stmt.target.name, stmt.value, stmt.span.start.line, depth)
        ) {
          return;
        }
        this.emitLine(`${this.emitLValue(stmt.target)} = ${this.emitExpr(stmt.value)};`, stmt.span.start.line, depth);
        return;
      case "LegacyVarDecl":
        this.emitLine(`Перем ${stmt.names.join(", ")};`, stmt.span.start.line, depth);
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
      case "CallStatement":
        this.emitLine(`${this.emitExpr(stmt.call)};`, stmt.span.start.line, depth);
        return;
    }
  }

  /** Имя метода-шага, если вызов — `Коллекция.Отобразить/Отфильтровать/Свернуть`. */
  private functionalMethod(call: A.CallExpression): { method: string; collection: A.Expr; fn: A.Expr; init?: A.Expr } | null {
    if (call.callee.kind !== "PropertyAccessExpression") return null;
    const raw = call.callee.property.toLowerCase();
    // Русские имена и англоязычные алиасы.
    const method =
      raw === "map" ? "отобразить" : raw === "filter" ? "отфильтровать" : raw === "reduce" ? "свернуть" : raw;
    if (method !== "отобразить" && method !== "отфильтровать" && method !== "свернуть") return null;
    if (call.args.length === 0) return null;
    const fn = call.args[0]!;
    // Аргумент-функция: имя функции либо безымянная стрелочная (лямбда).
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
    const item = this.nextTempName();
    // Приёмник может быть цепочкой (`xs.map(...).reduce(...)`): если это тоже
    // функциональный метод, сначала разворачиваем его во временную переменную.
    const collection = this.emitCollectionOperand(fm.collection, depth);
    // Шаг может быть лямбдой: её тело подставляется прямо в развёртку.
    const lambda = fm.fn.kind === "ArrowFunctionExpression" ? fm.fn : null;
    const fnName = lambda ? "" : this.emitExpr(fm.fn);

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
    if (!lambda) return `${fnName}(${args.join(", ")})`;
    return this.substituteLambda(lambda, args);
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
      case "UndefinedLiteral":
        return "Неопределено";
      case "NullLiteral":
        return "NULL";
      case "NameExpression":
        // Ссылка на вложенную функцию заменяется её вынесенным именем.
        return this.hoistedNames.get(e.name.toLowerCase()) ?? e.name;
      case "PropertyAccessExpression":
        return `${this.emitExpr(e.object)}.${e.property}`;
      case "IndexAccessExpression":
        return `${this.emitExpr(e.object)}[${this.emitExpr(e.index)}]`;
      case "CallExpression": {
        const args = e.args.map((a) => this.emitExpr(a)).join(", ");
        return `${this.emitExpr(e.callee)}(${args})`;
      }
      case "NewExpression": {
        const name = e.typeName.join(".");
        if (e.args.length === 0) return `Новый ${name}`;
        const args = e.args.map((a) => this.emitExpr(a)).join(", ");
        return `Новый ${name}(${args})`;
      }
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
    }
  }
}

export function emit(file: A.SourceFile, options: EmitOptions = {}): EmitResult {
  return new Emitter(options).emit(file);
}
