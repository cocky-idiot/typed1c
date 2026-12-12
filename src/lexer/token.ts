// Token definitions for the Typed BSL (.tsl) lexer.

import type { Position, Span } from "../ast/span.js";

export type TokenType =
  // literals
  | "number"
  | "string"
  | "date"
  // identifiers / punctuation
  | "ident"
  | "keyword"
  | "operator"
  | "punct"
  /** Строковый комментарий `// …` (для дословного сохранения исходника). */
  | "comment"
  | "eof";
export interface Token {
  type: TokenType;
  /** Original text as written (for idents/keywords). */
  lexeme: string;
  /** Lowercased key for case-insensitive resolution. */
  key: string;
  /** Decoded literal value, or numeric value. */
  value?: number | string | boolean;
  span: Span;
}

/** Canonical source position helpers. */
export function position(line: number, column: number, offset: number): Position {
  return { line, column, offset };
}

/**
 * 1C keywords / operators that are word-like. All matched case-insensitively.
 * The compiler preserves the author's original casing when emitting .bsl.
 */
export const KEYWORDS: ReadonlySet<string> = new Set(
  [
    // declarations / flow
    "функция",
    "процедура",
    "конецфункции",
    "конецпроцедуры",
    "экспорт",
    "перем",
    "если",
    "тогда",
    "иначеесли",
    "иначе",
    "конецесли",
    "пока",
    "цикл",
    "конеццикла",
    "для",
    "каждого",
    "из",
    "по",
    "возврат",
    "прервать",
    "продолжить",
    "попытка",
    "исключение",
    "конецпопытки",
    "новый",
    "тип",
    // type / literals
    "неопределено",
    "null",
    "истина",
    "ложь",
    "и",
    "или",
    "не",
    // by-value parameter marker
    "знач",
  ].map((k) => k.toLowerCase()),
);

export const OPERATORS: ReadonlySet<string> = new Set([
  "+",
  "-",
  "*",
  "/",
  "%",
  "=",
  "<>",
  "<",
  "<=",
  ">",
  ">=",
  "|",
  "?",
]);

export function isKeyword(key: string): boolean {
  return KEYWORDS.has(key);
}
