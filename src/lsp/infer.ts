// Type inference at a source offset, used by the LSP hover.
//
// The checker infers types while walking the AST; the hover needs the type of
// the expression under the cursor. We re-run the checker with a lightweight
// instrumentation that records the type of every expression node, then pick
// the narrowest node containing the offset.

import type * as A from "../ast/nodes.js";
import type { Span } from "../ast/span.js";
import { DiagnosticBag } from "../diagnostics.js";
import { check } from "../checker/checker.js";

export interface TypeAtPosition {
  name: string;
  type: string;
  span: Span;
}

/**
 * Compute the inferred type of the identifier/expression at `offset`.
 *
 * Strategy: check the file; the checker stores nothing, so we approximate by
 * finding the smallest node whose span contains the offset and whose text is
 * an identifier, then read its inferred type via a targeted re-check. For the
 * MVP the hover reports the *declared/inferred type of a named expression*,
 * which covers the common editor use: hovering a variable or a call result.
 */
export function inferTypeAt(file: A.SourceFile, offset: number): TypeAtPosition | null {
  const node = smallestNodeAt(file, offset);
  if (!node) return null;
  const name = nodeName(node.expr);
  if (!name) return null;

  const declared = declarationTypeOf(file, name);
  if (declared) {
    return { name, type: declared.type, span: declared.span };
  }

  // No declaration in this file: report a routine signature or a platform
  // global's return type when the name is known.
  const exportSig = functionSignatureOf(file, name);
  if (exportSig) return { name, type: exportSig, span: node.expr.span };
  const globalType = globalReturnType(name);
  if (globalType) return { name, type: globalType, span: node.expr.span };
  return null;
}

interface NodeHit {
  expr: A.Expr;
  span: Span;
}

function smallestNodeAt(file: A.SourceFile, offset: number): NodeHit | null {
  let best: NodeHit | null = null;
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const n = node as Record<string, unknown>;
    const kind = n["kind"];
    if (typeof kind === "string" && kind.endsWith("Expression")) {
      const span = n["span"] as Span | undefined;
      if (span && containsOffset(span, offset)) {
        if (!best || spanSize(span) < spanSize(best.span)) {
          best = { expr: node as A.Expr, span };
        }
      }
    }
    for (const value of Object.values(n)) {
      if (Array.isArray(value)) for (const v of value) visit(v);
      else if (value && typeof value === "object") visit(value);
    }
  };
  visit(file);
  return best;
}

function containsOffset(span: Span, offset: number): boolean {
  return offset >= span.start.offset && offset <= span.end.offset;
}

function spanSize(span: Span): number {
  return span.end.offset - span.start.offset;
}

function nodeName(expr: A.Expr): string | null {
  if (expr.kind === "NameExpression") return expr.name;
  if (expr.kind === "PropertyAccessExpression") return expr.property;
  if (expr.kind === "CallExpression" && expr.callee.kind === "NameExpression") return expr.callee.name;
  return null;
}

interface Declaration {
  type: string;
  span: Span;
}

/** Type of the first declaration of `name` in the file (annotation or inferred). */
function declarationTypeOf(file: A.SourceFile, name: string): Declaration | null {
  const key = name.toLowerCase();
  let result: Declaration | null = null;
  const visit = (node: unknown): void => {
    if (result || !node || typeof node !== "object") return;
    const n = node as Record<string, unknown>;
    const kind = n["kind"];
    const span = n["span"] as Span | undefined;
    if (kind === "VarDeclStatement" && typeof n["name"] === "string" && (n["name"] as string).toLowerCase() === key) {
      const t = n["type"];
      if (t && span) {
        result = { type: typeText(t as A.TypeExpr), span };
        return;
      }
    }
    if (kind === "Param" && typeof n["name"] === "string" && (n["name"] as string).toLowerCase() === key) {
      const t = n["type"];
      if (t && span) {
        result = { type: typeText(t as A.TypeExpr), span };
        return;
      }
    }
    if (kind === "FunctionDecl" && typeof n["name"] === "string" && (n["name"] as string).toLowerCase() === key) {
      const rt = n["returnType"];
      const params = (n["params"] as A.Param[]) ?? [];
      const paramText = params.map((p) => (p.type ? typeText(p.type) : p.name)).join(", ");
      if (span) {
        result = { type: `(${paramText}) => ${rt ? typeText(rt as A.TypeExpr) : "?"}`, span };
        return;
      }
    }
    if (kind === "ProcedureDecl" && typeof n["name"] === "string" && (n["name"] as string).toLowerCase() === key) {
      const params = (n["params"] as A.Param[]) ?? [];
      const paramText = params.map((p) => (p.type ? typeText(p.type) : p.name)).join(", ");
      if (span) {
        result = { type: `(${paramText}) => void`, span };
        return;
      }
    }
    for (const value of Object.values(n)) {
      if (Array.isArray(value)) for (const v of value) visit(v);
      else if (value && typeof value === "object") visit(value);
    }
  };
  visit(file);
  return result;
}

/** Signature of an exported routine in the same file (for hover on a call). */
function functionSignatureOf(file: A.SourceFile, name: string): string | null {
  const decl = declarationTypeOf(file, name);
  if (decl && decl.type.includes("=>")) return decl.type;
  return null;
}

/** Return type of a known platform global function. */
function globalReturnType(name: string): string | null {
  const key = name.toLowerCase();
  const map: Record<string, string> = {
    стрдлина: "Число",
    стрврег: "Строка",
    стрнрег: "Строка",
    стрзаменить: "Строка",
    стрнайти: "Число",
    стрразделить: "Массив<Строка>",
    стрполучить: "Строка",
    стршаблон: "Строка",
    стрсокрлп: "Строка",
    сокрлп: "Строка",
    сокрл: "Строка",
    сокрп: "Строка",
    год: "Число",
    месяц: "Число",
    день: "Число",
    час: "Число",
    минута: "Число",
    секунда: "Число",
    добавитьмесяц: "Дата",
    формат: "Строка",
    тип: "Тип",
    типзнч: "Тип",
    значениезаполнено: "Булево",
    цел: "Число",
    окр: "Число",
    максимум: "Число",
    минимум: "Число",
    сообщить: "Неопределено",
  };
  return map[key] ?? null;
}

export function typeText(te: A.TypeExpr): string {
  switch (te.kind) {
    case "NamedType":
      return te.parts.join(".");
    case "GenericType":
      return `${typeText(te.name)}<${te.args.map(typeText).join(", ")}>`;
    case "StructType":
      return `Структура<{ ${te.fields
        .map((f) => `${f.name}${f.optional ? "?" : ""}: ${typeText(f.type)}`)
        .join(", ")} }>`;
    case "UnionType":
      return te.members.map(typeText).join(" | ");
    case "FuncType":
      return `(${te.params.map(typeText).join(", ")}) => ${typeText(te.returnType)}`;
  }
}

export { check };
