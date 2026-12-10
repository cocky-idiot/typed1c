// Span coordinates for every token and AST node.
// Lines and columns are 1-based, matching 1C tooling conventions.

export interface Position {
  /** 1-based line */
  line: number;
  /** 1-based column */
  column: number;
  /** 0-based absolute offset */
  offset: number;
}

export interface Span {
  file: string;
  start: Position;
  end: Position;
}

export function span(file: string, start: Position, end: Position): Span {
  return { file, start, end };
}
