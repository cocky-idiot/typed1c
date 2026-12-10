// Type-checker for Typed BSL (MVP, spec v3).

import type * as A from "../ast/nodes.js";
import type { Span } from "../ast/span.js";
import { DiagnosticBag } from "../diagnostics.js";
import * as T from "../types/types.js";
import { GLOBALS, methodsFor, resolveTypeName, collectionName } from "./platform.js";

interface Binding {
  name: string;
  type: T.Type;
  /** Assigned, or declared by a parameter / `Перем` (may be used). */
  initialized: boolean;
}

interface RoutineInfo {
  name: string;
  params: T.Type[];
  /** `undefined` when the routine is a procedure (no return value). */
  returnType: T.Type | undefined;
  isFunction: boolean;
  span: Span;
}

export interface CheckOptions {
  strict: boolean;
}

export class Checker {
  private readonly scopes: Map<string, Binding>[] = [];
  private readonly routines = new Map<string, RoutineInfo>();
  private readonly typeAliases = new Map<string, A.TypeExpr>();
  private currentReturnType: T.Type = T.ANY;
  private currentIsFunction = false;

  constructor(
    private readonly diagnostics: DiagnosticBag,
    private readonly options: CheckOptions,
  ) {}

  checkModule(file: A.SourceFile): void {
    this.pushScope();
    // Type aliases first.
    for (const item of file.items) {
      if (item.kind === "TypeAliasDecl") this.typeAliases.set(item.name.toLowerCase(), item.type);
    }
    // Hoist routine signatures.
    for (const item of file.items) {
      if (item.kind === "FunctionDecl") {
        this.routines.set(item.name.toLowerCase(), {
          name: item.name,
          params: item.params.map((p) => (p.type ? this.resolveType(p.type) : T.ANY)),
          returnType: item.returnType
            ? this.resolveType(item.returnType)
            : this.inferReturnType(item.body),
          isFunction: true,
          span: item.span,
        });
      } else if (item.kind === "ProcedureDecl") {
        this.routines.set(item.name.toLowerCase(), {
          name: item.name,
          params: item.params.map((p) => (p.type ? this.resolveType(p.type) : T.ANY)),
          returnType: undefined,
          isFunction: false,
          span: item.span,
        });
      }
    }
    for (const item of file.items) {
      switch (item.kind) {
        case "TypeAliasDecl":
          break;
        case "FunctionDecl":
          this.checkRoutine(item);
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
        const alias = this.resolveAlias(te.parts);
        if (alias) return this.resolveType(alias);
        return resolveTypeName(te.parts);
      }
      case "GenericType": {
        const args = te.args.map((a) => this.resolveType(a));
        const base = resolveTypeName(te.name.parts);
        if (base.kind === "Collection") {
          return { kind: "Generic", name: base.name, args };
        }
        return T.ANY;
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

  private resolveAlias(parts: string[]): A.TypeExpr | undefined {
    if (parts.length !== 1) return undefined;
    return this.typeAliases.get(parts[0]!.toLowerCase());
  }

  /**
   * Best-effort return-type inference for a function without an annotation:
   * scan the body for `Возврат <expr>` and join the literal kinds. This is a
   * hoisting-time approximation; full CFG inference is a later stage.
   */
  private inferReturnType(body: A.Statement[]): T.Type {
    const types: T.Type[] = [];
    const scan = (stmts: A.Statement[]): void => {
      for (const s of stmts) {
        if (s.kind === "ReturnStatement" && s.value) types.push(this.literalType(s.value));
        else if (s.kind === "IfStatement") {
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
    return types.length > 0 ? T.union(types) : T.ANY;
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

  private checkRoutine(decl: A.FunctionDecl | A.ProcedureDecl): void {
    this.pushScope();
    const declaredReturn: A.TypeExpr | null = decl.kind === "FunctionDecl" ? decl.returnType : null;
    this.currentReturnType =
      decl.kind === "FunctionDecl"
        ? declaredReturn
          ? this.resolveType(declaredReturn)
          : T.ANY
        : T.UNDEFINED;
    this.currentIsFunction = decl.kind === "FunctionDecl";

    for (const p of decl.params) {
      const ptype = p.type ? this.resolveType(p.type) : this.implicitAny(p.span, p.name);
      if (p.defaultValue) {
        const dt = this.checkExpr(p.defaultValue);
        this.ensureAssignable(dt, ptype, p.defaultValue.span, `значение по умолчанию параметра "${p.name}"`);
      }
      this.declare(p.name, ptype, true, p.span);
    }

    this.checkBody(decl.body);

    if (this.options.strict && decl.kind === "FunctionDecl" && !bodyAlwaysReturns(decl.body)) {
      this.diagnostics.error(decl.span, `Функция "${decl.name}" не возвращает значение во всех ветках`, "E3010");
    }
    this.popScope();
  }

  private checkBody(body: A.Statement[]): void {
    for (const s of body) this.checkStatement(s);
  }

  // ===== statements =====

  private checkStatement(stmt: A.Statement): void {
    switch (stmt.kind) {
      case "VarDeclStatement": {
        const declared = stmt.type ? this.resolveType(stmt.type) : null;
        if (stmt.init) {
          // Declare first with the annotated/unknown type so self-references
          // and method calls inside the initializer see a binding; typed
          // `Массив<T>` annotations are refined by the initializer type when
          // the initializer is an unparameterized collection.
          const provisional = declared ?? T.ANY;
          this.declare(stmt.name, provisional, false, stmt.span);
          // The initializer may refer to the variable itself (e.g. recursion is
          // unusual, but method calls on the collection require element info).
          // Evaluate the initializer into a temporary binding.
          const b = this.lookup(stmt.name)!;
          const saved = b.type;
          if (declared) b.type = declared;
          const t = this.checkExpr(stmt.init);
          b.type = saved;
          const finalType = declared ? this.combineDeclared(declared, t) : t;
          if (declared) this.ensureAssignable(t, declared, stmt.init.span, `переменная "${stmt.name}"`);
          b.type = finalType;
          b.initialized = true;
          return;
        } else {
          if (!declared) {
            this.declare(stmt.name, this.implicitAny(stmt.span, stmt.name), false, stmt.span);
          } else {
            this.declare(stmt.name, declared, false, stmt.span);
          }
        }
        return;
      }
      case "AssignStatement": {
        const valueType = this.checkExpr(stmt.value);
        this.checkAssignmentTarget(stmt.target, valueType);
        return;
      }
      case "LegacyVarDecl": {
        for (const n of stmt.names) this.declare(n, T.ANY, true, stmt.span);
        return;
      }
      case "BreakStatement":
      case "ContinueStatement":
        // Loop-context validation is done in checkStatementList via a stack.
        if (this.loopDepth === 0) {
          this.diagnostics.error(stmt.span, "Оператор допустим только внутри цикла", "E3020");
        }
        return;
      case "IfStatement": {
        // Broader branch first: evaluate and narrow the condition, then check
        // both bodies in narrowed environments (true branch and else).
        for (const branch of stmt.branches) {
          const narrowed = this.narrowEnvironment(branch.condition);
          this.checkExpr(branch.condition);
          this.withEnvironment(narrowed, () => this.checkBody(branch.body));
        }
        if (stmt.elseBody) {
          const elseEnv = new Map<string, T.Type>();
          // Negation of the first condition narrows the else branch.
          this.narrowInto(stmt.branches[0]!.condition, elseEnv, true);
          this.withEnvironment(elseEnv, () => this.checkBody(stmt.elseBody!));
        }
        return;
      }
      case "WhileStatement": {
        this.checkExpr(stmt.condition);
        this.loopDepth++;
        this.checkBody(stmt.body);
        this.loopDepth--;
        return;
      }
      case "ForStatement": {
        const fromT = this.checkExpr(stmt.from);
        const toT = this.checkExpr(stmt.to);
        this.ensureNumeric(fromT, stmt.from.span, "начало цикла");
        this.ensureNumeric(toT, stmt.to.span, "конец цикла");
        this.pushScope();
        this.declare(stmt.variable, T.NUMBER, true, stmt.span);
        this.loopDepth++;
        this.checkBody(stmt.body);
        this.loopDepth--;
        this.popScope();
        return;
      }
      case "ForEachStatement": {
        const collT = this.checkExpr(stmt.collection);
        const elem = this.elementType(collT);
        this.pushScope();
        this.declare(stmt.variable, elem, true, stmt.span);
        this.loopDepth++;
        // A break/continue inside a loop is legal; continue past the not-found
        // path is outside this loop's reachability.
        this.checkBody(stmt.body);
        this.loopDepth--;
        this.popScope();
        return;
      }
      case "ReturnStatement": {
        if (!this.currentIsFunction) {
          if (stmt.value) this.diagnostics.error(stmt.span, "Процедура не может возвращать значение", "E3021");
          return;
        }
        const t = stmt.value ? this.checkExpr(stmt.value) : T.UNDEFINED;
        this.ensureAssignable(t, this.currentReturnType, stmt.span, "возвращаемое значение");
        return;
      }
      case "TryStatement":
        this.checkBody(stmt.tryBody);
        this.checkBody(stmt.catchBody);
        return;
      case "CallStatement":
        this.checkExpr(stmt.call);
        return;
    }
  }

  private loopDepth = 0;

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
        return;
      }
      this.ensureAssignable(valueType, b.type, target.span, `переменная "${target.name}"`);
      b.initialized = true;
      return;
    }
    if (target.kind === "PropertyAccessExpression") {
      const objT = this.checkExpr(target.object);
      this.checkPropertyWrite(objT, target.property, valueType, target.span);
      return;
    }
    const objT = this.checkExpr(target.object);
    const idxT = this.checkExpr(target.index);
    if (collectionName(objT) === "Массив") {
      this.ensureAssignable(idxT, T.NUMBER, target.index.span, "индекс массива");
    }
    return;
  }

  private checkPropertyWrite(objT: T.Type, prop: string, valueType: T.Type, span: Span): void {
    if (objT.kind === "Struct") {
      const field = objT.fields.get(prop.toLowerCase());
      if (!field) {
        this.diagnostics.error(span, `Структура не содержит поля "${prop}"`, "E3030");
        return;
      }
      this.ensureAssignable(valueType, field.type, span, `поле "${prop}"`);
    }
  }

  // ===== expressions =====

  private checkExpr(e: A.Expr): T.Type {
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
          if (!b.initialized) {
            if (this.options.strict) {
              this.diagnostics.error(e.span, `Переменная "${e.name}" используется до первой записи`, "E3040");
            } else {
              this.diagnostics.warning(e.span, `Переменная "${e.name}" используется до первой записи`, "W3040");
            }
          }
          return b.type;
        }
        const g = GLOBALS.get(e.name.toLowerCase());
        if (g) {
          return {
            kind: "Function",
            params: g.variadic ? null : g.params ?? [],
            returnType: g.returnType,
          };
        }
        const routine = this.routines.get(e.name.toLowerCase());
        if (routine && routine.returnType) {
          return { kind: "Function", params: routine.params, returnType: routine.returnType };
        }
        return T.ANY;
      }
      case "CallExpression": {
        const argTypes = e.args.map((a) => this.checkExpr(a));
        const calleeT = this.checkExpr(e.callee);

        if (calleeT.kind === "Function") {
          if (calleeT.params) this.checkCallArgs(calleeT.params, argTypes, e.span);
          return calleeT.returnType;
        }

        // Method call on a value: resolve receiver type.
        if (e.callee.kind === "PropertyAccessExpression") {
          const recvT = this.checkExpr(e.callee.object);
          const meth = methodsFor(recvT).get(e.callee.property.toLowerCase());
          if (meth) {
            if (meth.params) this.checkCallArgs(meth.params, argTypes, e.span);
            return meth.returnType;
          }
          // Unknown method on a known struct is an error.
          if (recvT.kind === "Struct") {
            this.diagnostics.error(e.span, `Структура не содержит поля/метода "${e.callee.property}"`, "E3031");
          }
          return T.ANY;
        }
        return T.ANY;
      }
      case "PropertyAccessExpression": {
        const objT = this.checkExpr(e.object);
        if (objT.kind === "Struct") {
          const field = objT.fields.get(e.property.toLowerCase());
          if (!field) {
            this.diagnostics.error(e.span, `Структура не содержит поля "${e.property}"`, "E3032");
            return T.ANY;
          }
          return field.optional ? T.union([field.type, T.UNDEFINED]) : field.type;
        }
        if (objT.kind === "Collection" || objT.kind === "Generic") {
          const meth = methodsFor(objT).get(e.property.toLowerCase());
          if (meth) return meth.returnType;
        }
        return T.ANY;
      }
      case "IndexAccessExpression": {
        const objT = this.checkExpr(e.object);
        const idxT = this.checkExpr(e.index);
        if (collectionName(objT) === "Массив") {
          this.ensureAssignable(idxT, T.NUMBER, e.index.span, "индекс массива");
          return this.elementType(objT);
        }
        if (collectionName(objT) === "Соответствие" && objT.kind === "Generic") {
          return T.union([objT.args[1] ?? T.ANY, T.UNDEFINED]);
        }
        return T.ANY;
      }
      case "NewExpression": {
        const typeName = e.typeName.join(".").toLowerCase();
        const argTypes = e.args.map((a) => this.checkExpr(a));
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
        if (typeName === "структура") {
          // `Новый Структура` is checked against a target struct only via
          // the annotation; here we accept any args (spec §5).
          return { kind: "Collection", name: "Структура" };
        }
        return T.ANY;
      }
      case "UnaryExpression": {
        const t = this.checkExpr(e.operand);
        if (e.operator === "Не") {
          this.ensureAssignable(t, T.BOOLEAN, e.operand.span, "операнд 'Не'");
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
            // String concatenation is allowed.
            if (lt.kind === "Primitive" && lt.name === "Строка") return T.STRING;
            this.ensureNumeric(lt, e.left.span, "оператор '+'");
            this.ensureNumeric(rt, e.right.span, "оператор '+'");
            return T.NUMBER;
          default:
            this.ensureNumeric(lt, e.left.span, `оператор "${e.operator}"`);
            this.ensureNumeric(rt, e.right.span, `оператор "${e.operator}"`);
            return T.NUMBER;
        }
      }
      case "TernaryExpression": {
        this.checkExpr(e.condition);
        const t1 = this.checkExpr(e.thenExpr);
        const t2 = this.checkExpr(e.elseExpr);
        return T.union([t1, t2]);
      }
    }
  }

  private checkCallArgs(params: T.Type[], argTypes: T.Type[], span: Span): void {
    if (argTypes.length !== params.length) {
      this.diagnostics.error(
        span,
        `Ожидалось аргументов: ${params.length}, передано: ${argTypes.length}`,
        "E3050",
      );
      return;
    }
    for (let i = 0; i < params.length; i++) {
      this.ensureAssignable(argTypes[i]!, params[i]!, span, `аргумент ${i + 1}`);
    }
  }

  private elementType(t: T.Type): T.Type {
    if (t.kind === "Generic") return t.args[0] ?? T.ANY;
    if (t.kind === "Collection") return t.element ?? T.ANY;
    return T.ANY;
  }

  // ===== narrowing =====

  private narrowEnvironment(cond: A.Expr): Map<string, T.Type> {
    const env = new Map<string, T.Type>();
    this.narrowInto(cond, env);
    return env;
  }

  private narrowInto(cond: A.Expr, env: Map<string, T.Type>, negate = false): void {
    if (cond.kind === "BinaryExpression" && (cond.operator === "И" || cond.operator === "Или")) {
      // For `И` in a true branch, narrow both sides; for `Или`, stop.
      if ((cond.operator === "И" && !negate) || (cond.operator === "Или" && negate)) {
        this.narrowInto(cond.left, env, negate);
        this.narrowInto(cond.right, env, negate);
      }
      return;
    }
    if (cond.kind === "UnaryExpression" && cond.operator === "Не") {
      this.narrowInto(cond.operand, env, !negate);
      return;
    }
    // x <> Неопределено / x = Неопределено
    if (cond.kind === "BinaryExpression" && (cond.operator === "=" || cond.operator === "<>")) {
      const target = cond.left.kind === "NameExpression" ? cond.left : cond.right.kind === "NameExpression" ? cond.right : null;
      const other = cond.left.kind === "NameExpression" ? cond.right : cond.right.kind === "NameExpression" ? cond.left : null;
      if (target && other && other.kind === "UndefinedLiteral") {
        const nonUndef = cond.operator === "=" ? negate : !negate;
        const b = this.lookup(target.name);
        if (b && nonUndef) {
          env.set(target.name.toLowerCase(), removeUndefined(b.type));
        }
        return;
      }
    }
    // ТипЗнч(x) = Тип("Строка")
    if (cond.kind === "BinaryExpression" && cond.operator === "=") {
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
        if (t && !negate) env.set(name.toLowerCase(), t);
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
      const b = this.lookup(name);
      if (b) env.set(name.toLowerCase(), narrowFilled(b.type));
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

  private ensureAssignable(source: T.Type, target: T.Type, span: Span, what: string): void {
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

function typeFromTypeName(name: string): T.Type | null {
  return resolveTypeName([name]);
}

export function check(file: A.SourceFile, options: CheckOptions, diagnostics = new DiagnosticBag()): DiagnosticBag {
  new Checker(diagnostics, options).checkModule(file);
  return diagnostics;
}
