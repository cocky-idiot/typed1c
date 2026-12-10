// Diagnostics infrastructure shared by lexer, parser and checker.

import type { Span } from "./ast/span.js";

export type Severity = "error" | "warning" | "info";

export interface Diagnostic {
  severity: Severity;
  message: string;
  code: string;
  span: Span;
  source?: string;
}

export class DiagnosticBag {
  readonly items: Diagnostic[] = [];

  add(d: Diagnostic): void {
    this.items.push(d);
  }

  error(span: Span, message: string, code = "E0000"): void {
    this.add({ severity: "error", message, code, span });
  }

  warning(span: Span, message: string, code = "W0000"): void {
    this.add({ severity: "warning", message, code, span });
  }

  get hasErrors(): boolean {
    return this.items.some((d) => d.severity === "error");
  }

  get errorCount(): number {
    return this.items.filter((d) => d.severity === "error").length;
  }
}

/** Compile-time error raised for unrecoverable situations during a pass. */
export class CompileError extends Error {
  readonly span: Span;
  readonly code: string;

  constructor(span: Span, message: string, code = "E0000") {
    super(message);
    this.span = span;
    this.code = code;
  }
}

/**
 * Format a diagnostic as "file:line:col: severity CODE: message".
 */
export function formatDiagnostic(d: Diagnostic): string {
  const { file, start } = d.span;
  return `${file}:${start.line}:${start.column}: ${d.severity} ${d.code}: ${d.message}`;
}
