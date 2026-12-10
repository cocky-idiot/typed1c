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

  constructor(options: EmitOptions = {}) {
    this.indentUnit = options.indent ?? "\t";
  }

  emit(file: A.SourceFile): EmitResult {
    for (const item of file.items) {
      this.emitModuleItem(item, 0);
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
        return; // fully erased
      case "FunctionDecl":
        return this.emitFunction(item, depth);
      case "ProcedureDecl":
        return this.emitProcedure(item, depth);
      default:
        return this.emitStatement(item, depth);
    }
  }

  private emitFunction(fn: A.FunctionDecl, depth: number): void {
    const params = fn.params.map((p) => this.emitParam(p)).join(", ");
    const exportKw = fn.export ? " Экспорт" : "";
    this.emitLine(`Функция ${fn.name}(${params})${exportKw}`, fn.span.start.line, depth);
    this.emitBody(fn.body, depth + 1);
    this.emitLine("КонецФункции", null, depth);
  }

  private emitProcedure(fn: A.ProcedureDecl, depth: number): void {
    const params = fn.params.map((p) => this.emitParam(p)).join(", ");
    const exportKw = fn.export ? " Экспорт" : "";
    this.emitLine(`Процедура ${fn.name}(${params})${exportKw}`, fn.span.start.line, depth);
    this.emitBody(fn.body, depth + 1);
    this.emitLine("КонецПроцедуры", null, depth);
  }

  private emitParam(p: A.Param): string {
    // Type annotation is erased; default value survives.
    if (p.defaultValue) return `${p.name} = ${this.emitExpr(p.defaultValue)}`;
    return p.name;
  }

  private emitBody(body: A.Statement[], depth: number): void {
    for (const s of body) this.emitStatement(s, depth);
  }

  private emitStatement(stmt: A.Statement, depth: number): void {
    switch (stmt.kind) {
      case "LocalTypeAlias":
        return; // тип стирается полностью
      case "VarDeclStatement": {
        // Decision A: declaration without initializer is not emitted at all.
        if (stmt.init === null) return;
        this.emitLine(`${stmt.name} = ${this.emitExpr(stmt.init)};`, stmt.span.start.line, depth);
        return;
      }
      case "AssignStatement":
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
      case "ReturnStatement":
        this.emitLine(
          stmt.value ? `Возврат ${this.emitExpr(stmt.value)};` : "Возврат;",
          stmt.span.start.line,
          depth,
        );
        return;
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
        return e.name;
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
