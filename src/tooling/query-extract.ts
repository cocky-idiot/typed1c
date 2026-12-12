// Извлечение текстов запросов из исходников 1С (`.bsl`/`.tsl`).
//
// Находит многострочные литералы, начинающиеся с `ВЫБРАТЬ`, и возвращает их
// «чистый» текст (без `|`-разметки и удвоенных кавычек) вместе с позицией в файле.

import { stripQueryDecorations } from "./query.js";

export interface ExtractedQuery {
  /** 1-based строка начала литерала. */
  line: number;
  /** Текст запроса, пригодный для разбора. */
  text: string;
}

const START_RE = /"(\s*ВЫБРАТЬ[\s\S]*)$/i;

/**
 * Выбрать запросы из исходника. Литерал считается законченным, когда строка
 * заканчивается закрывающей кавычкой (с учётом экранирования `""`).
 */
export function extractQueries(source: string): ExtractedQuery[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out: ExtractedQuery[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = START_RE.exec(lines[i]!);
    if (!m) continue;
    // Первая строка уже может содержать закрывающую кавычку (`"ВЫБРАТЬ x ИЗ …"`)
    // — тогда литерал однострочный.
    const parts: string[] = [m[1]!];
    let j = i;
    while (!hasClosingQuote(parts[parts.length - 1]!) && j + 1 < lines.length) {
      j++;
      parts.push(lines[j]!);
    }
    out.push({ line: i + 1, text: stripQueryDecorations(quote(parts.join("\n"))) });
    i = j;
  }
  return out;
}

function quote(body: string): string {
  return `"${body}"`;
}

/**
 * Есть ли в строке закрывающая кавычка (нечётное число `"` со следующей за ней
 * некавычкой; `""` — экранированная кавычка внутри литерала).
 */
function hasClosingQuote(line: string): boolean {
  const count = (line.match(/"/g) ?? []).length;
  return count % 2 === 1;
}
