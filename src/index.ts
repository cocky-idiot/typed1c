// Public API of Typed BSL.

export { compile } from "./compile.js";
export type { CompileOptions, CompileResult } from "./compile.js";
export { lex } from "./lexer/lexer.js";
export { parse } from "./parser/parser.js";
export { emit } from "./codegen/emitter.js";
export type { EmitResult, EmitOptions, LineMapEntry } from "./codegen/emitter.js";
export { DiagnosticBag, formatDiagnostic } from "./diagnostics.js";
export type { Diagnostic, Severity } from "./diagnostics.js";
export type * as AST from "./ast/nodes.js";
