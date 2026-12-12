// Type-at-position for editors: runs the checker once and records the
// effective type of every expression (after narrowing/substitution).

import { compile } from "../compile.js";
import type { Span } from "../ast/span.js";
import { parse } from "../parser/parser.js";
import { check } from "../checker/checker.js";
import type { Type } from "../types/types.js";
import { typeToString } from "../types/types.js";
import { formatDiagnostic } from "../diagnostics.js";
import { DiagnosticBag } from "../diagnostics.js";

export interface HoverInfo {
  name: string | null;
  type: string;
  span: Span;
}

interface Observation {
  span: Span;
  type: Type;
}

export interface AnalyzeResult {
  bsl: string;
  diagnostics: string[];
  /** Effective types by span, for hover. */
  observations: Observation[];
}

/**
 * Compile the source and collect the effective type of every expression.
 * `compile` is reused for generation/diagnostics; the checker is run a second
 * time with a type hook to record positions.
 */
export function analyze(
  source: string,
  opts: {
    file?: string;
    strict?: boolean;
    /** Разбор текста запроса (`tsl queries --decls`) — для Playground. */
    queryColumns?: (text: string) => { columns: { name: string; type: import("../tooling/query.js").ColumnType }[] };
  } = {},
): AnalyzeResult {
  const file = opts.file ?? "<playground>";
  const compiled = compile(source, { file, strict: opts.strict, queryColumns: opts.queryColumns });
  const diagnostics = compiled.diagnostics.map(formatDiagnostic);

  const { file: ast } = parse(file, source);
  const observations: Observation[] = [];
  const bag = new DiagnosticBag();
  check(
    ast,
    {
      strict: opts.strict ?? false,
      queryColumns: opts.queryColumns,
      onType: (span, type) => observations.push({ span, type }),
    },
    bag,
  );

  return { bsl: compiled.bsl, diagnostics, observations };
}

/** The narrowest observed expression containing `offset`, rendered. */
export function typeAtObservations(
  source: string,
  observations: Observation[],
  offset: number,
): HoverInfo | null {
  let best: Observation | null = null;
  for (const o of observations) {
    if (offset < o.span.start.offset || offset > o.span.end.offset) continue;
    const size = o.span.end.offset - o.span.start.offset;
    const bestSize = best ? best.span.end.offset - best.span.start.offset : Number.POSITIVE_INFINITY;
    // Prefer identifier-like nodes: a name/property span is exactly the text.
    if (size < bestSize) best = o;
  }
  if (!best) return null;
  const name = identifierSpanText(source, best.span);
  if (!name) return null;
  return { name, type: typeToString(best.type), span: best.span };
}

function identifierSpanText(source: string, span: Span): string | null {
  const text = source.slice(span.start.offset, span.end.offset);
  return /^[\p{L}\p{N}_]+$/u.test(text) ? text : null;
}

export { typeToString };
