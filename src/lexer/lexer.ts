// Lexer for Typed BSL (.tsl).
//
// Notes:
//  * Identifiers are Cyrillic-aware and matched case-insensitively via `key`.
//  * Multi-line string literals in 1C: a line starting with `|` continues the
//    previous string literal. We join those lines into a single token (raw text
//    preserved; `value` keeps the literal content, including newlines).
//  * Dates are single-quoted literals: '20260101' and '20260101120000'.
//  * Comments: `//` to end of line. Block comments `/* ... */` are not part of
//    1C and are rejected to keep the grammar closed. Комментарии сохраняются
//    как токены (`type: "comment"`) — парсер привязывает их к исходным
//    строкам, чтобы `.bsl → .tsl → .bsl` печатал их дословно.

import { DiagnosticBag } from "../diagnostics.js";
import type { Position, Span } from "../ast/span.js";
import { isKeyword, type Token } from "./token.js";

const IDENT_START = /[A-Za-zА-Яа-яЁё_]/;
const IDENT_PART = /[A-Za-zА-Яа-яЁё0-9_]/;
// 1C allows an attached member access `Объект.Свойство` with no spaces around
// the dot. Inside an identifier we keep the dotted name together, then the
// parser splits it into a PropertyAccess chain.
const IDENT_DOTTED = /[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*(?:\.[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)*/;
const DIGIT = /[0-9]/;

export interface LexResult {
  tokens: Token[];
  diagnostics: DiagnosticBag;
}

export function lex(file: string, source: string): LexResult {
  const diagnostics = new DiagnosticBag();
  // BOM (U+FEFF) в начале файла — не часть текста программы: пропускаем,
  // иначе лексер не узнаёт первый идентификатор.
  if (source.startsWith("\uFEFF")) source = source.slice(1);
  const tokens: Token[] = [];
  let offset = 0;
  let line = 1;
  let column = 1;

  function pos(): Position {
    return { line, column, offset };
  }

  function advance(n = 1): void {
    for (let i = 0; i < n; i++) {
      if (source[offset] === "\n") {
        line++;
        column = 1;
      } else {
        column++;
      }
      offset++;
    }
  }

  function makeSpan(start: Position): Span {
    return { file, start, end: pos() };
  }

  function push(token: Omit<Token, "span"> & { span?: Span }, start: Position): void {
    tokens.push({ ...token, span: makeSpan(start) } as Token);
  }

  function eof(): boolean {
    return offset >= source.length;
  }

  while (!eof()) {
    // skip whitespace
    if (/\s/.test(source[offset]!)) {
      advance();
      continue;
    }

    // comments (сохраняются как токены: исходник печатается обратно дословно)
    if (source[offset] === "/" && source[offset + 1] === "/") {
      const start = pos();
      const from = offset;
      while (!eof() && source[offset] !== "\n") advance();
      const text = source.slice(from, offset);
      tokens.push({ type: "comment", lexeme: text, key: text, span: makeSpan(start) });
      continue;
    }

    const start = pos();
    const ch = source[offset]!;

    // identifiers / keywords
    if (IDENT_START.test(ch)) {
      // 1C attached member access: `Объект.Свойство`. Whitespace before the
      // dot is allowed and binds into the same identifier token.
      const rest = source.slice(offset).match(IDENT_DOTTED);
      const text = rest ? rest[0] : ch;
      advance(text.length);
      const key = text.toLowerCase();
      if (isKeyword(key)) {
        push({ type: "keyword", lexeme: text, key }, start);
      } else {
        push({ type: "ident", lexeme: text, key }, start);
      }
      continue;
    }

    // numbers
    if (DIGIT.test(ch)) {
      let raw = "";
      while (!eof() && DIGIT.test(source[offset]!)) {
        raw += source[offset];
        advance();
      }
      // Fractional part is a fractional number only when not followed by a dot
      // (the latter is member access, e.g. `1.Метод`).
      if (source[offset] === "." && DIGIT.test(source[offset + 1] ?? "")) {
        raw += ".";
        advance();
        while (!eof() && DIGIT.test(source[offset]!)) {
          raw += source[offset];
          advance();
        }
      }
      push({ type: "number", lexeme: raw, key: raw, value: Number(raw) }, start);
      continue;
    }

    // single-quoted date literals
    if (ch === "'") {
      let raw = "'";
      advance();
      while (!eof() && source[offset] !== "'") {
        raw += source[offset];
        advance();
      }
      if (source[offset] === "'") {
        raw += "'";
        advance();
      } else {
        diagnostics.error(makeSpan(start), "Незакрытый литерал даты", "E1001");
      }
      push({ type: "date", lexeme: raw, key: raw, value: raw.slice(1, -1) }, start);
      continue;
    }

    // double-quoted string literals, with 1C multi-line `|` continuation
    if (ch === '"') {
      const literal = readString();
      push({ type: "string", lexeme: literal.raw, key: literal.value, value: literal.value }, start);
      continue;
    }

    // operators, longest match first
    const two = source.slice(offset, offset + 2);
    // `=>` — стрелочная запись функции (наш сахар, не 1С).
    if (two === "=>" || two === "??" || two === "<=" || two === ">=" || two === "<>") {
      advance(2);
      push({ type: "operator", lexeme: two, key: two }, start);
      continue;
    }

    if ("+-*/%=<>|?()[],;:{}.#&".includes(ch)) {
      advance();
      const type = "+-*/%=<>".includes(ch) ? "operator" : "punct";
      push({ type, lexeme: ch, key: ch }, start);
      continue;
    }

    advance();
    diagnostics.error(makeSpan(start), `Неожиданный символ: '${ch}'`, "E1002");
  }

  const start = pos();
  push({ type: "eof", lexeme: "", key: "<eof>" }, start);

  return { tokens, diagnostics };

  function readString(): { raw: string; value: string } {
    let raw = "";
    let value = "";
    // consume opening quote
    raw += source[offset];
    advance();
    // Отступ строк-продолжений (`\t|…`) — часть форматирования, а не
    // содержимое: отрезаем его для `value`, `raw` сохраняет дословно.
    while (!eof()) {
      const c = source[offset]!;
      if (c === '"') {
        // "" is an escaped quote
        if (source[offset + 1] === '"') {
          raw += '""';
          value += '"';
          advance(2);
          continue;
        }
        raw += '"';
        advance();
        break;
      }
      if (c === "\n") {
        // Continue multi-line strings only when the next non-blank line
        // begins with `|`.
        let j = offset + 1;
        while (j < source.length && (source[j] === " " || source[j] === "\t")) j++;
        const nextIsCont = source[j] === "|";
        if (nextIsCont) {
          // Newline stays in the value; the `|` prefix is syntax, not content.
          // Отступ перед `|` — форматирование кода (EDT выравнивает его до
          // литерала): в содержимое не входит, но в `raw` сохраняется.
          raw += "\n";
          value += "\n";
          advance();
          while (!eof() && (source[offset] === " " || source[offset] === "\t")) {
            raw += source[offset];
            advance();
          }
          // consume the `|` continuation marker
          if (source[offset] === "|") {
            raw += "|";
            advance();
          }
          continue;
        }
        break;
      }
      raw += c;
      value += c;
      advance();
    }
    return { raw, value };
  }
}
