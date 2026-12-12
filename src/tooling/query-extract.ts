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

// Открывающая кавычка литерала. `ВЫБРАТЬ` задано escape-кодами: в этом
// регексе (после `"(`) литералы кириллицы надёжнее не писать.
const START_RE = new RegExp('"(.{0,3}' + "\\u0412\\u042b\\u0411\\u0420\\u0410\\u0422\\u042c" + ')[\\s\\S]*$', "u");
/**
 * Комментарий 1С: `// …` до конца строки — в нём может быть закомментированный
 * запрос целиком. Двойная кавычка внутри комментария литерал не открывает.
 */
const COMMENT_AT_RE = /\/\//;

/**
 * Выбрать запросы из исходника. Литерал считается законченным, когда строка
 * заканчивается закрывающей кавычкой (с учётом экранирования `""`).
 */
export function extractQueries(source: string): ExtractedQuery[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out: ExtractedQuery[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const m = START_RE.exec(line);
    if (!m) continue;
    // `//Запрос.Текст = "ВЫБРАТЬ …` — закомментированный код, не запрос.
    // Комментарий — только перед кавычкой, открывающей литерал с `ВЫБРАТЬ`.
    const quoteAt = line.indexOf(m[1]!) - 1;
    const before = line.slice(0, quoteAt);
    if (COMMENT_AT_RE.test(before)) continue;
    // Открывающая кавычка литерала — та, что перед `ВЫБРАТЬ`.
    const openAt = quoteAt;
    const parts: string[] = [line.slice(openAt + 1)];
    let j = i;
    // Первая строка уже может закрывать литерал (`"ВЫБРАТЬ x ИЗ …"`).
    // Ищем первую непарную кавычку в каждой новой строке.
    while (!hasClosingQuote(parts[parts.length - 1]!) && j + 1 < lines.length) {
      j++;
      parts.push(lines[j]!);
    }
    let body = parts.join("\n");
    const closeAt = closingQuoteIndex(body);
    if (closeAt >= 0) body = body.slice(0, closeAt);
    body = body.split("\n").map((l) => l.replace(/^\s*\|/, "")).join("\n");
    out.push({ line: i + 1, text: body.replace(/""/g, '"') });
    i = j;
  }
  return out;
}

function quote(body: string): string {
  return '"' + body + '"';
}

/**
 * Есть ли в строке закрывающая кавычка (нечётное число `"` со следующей за ней
 * некавычкой; `""` — экранированная кавычка внутри литерала).
 */
/** Индекс закрывающей кавычки в теле литерала, или -1. */
function closingQuoteIndex(body: string): number {
  // Тело начинается СРАЗУ после открывающей кавычки. Закрывающая — первая
  // непарная: внутри строки `""` — экранированная кавычка.
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== '"') continue;
    if (body[i + 1] === '"') {
      i++;
      continue;
    }
    return i;
  }
  return -1;
}

/**
 * Закончился ли строковый литерал: кавычки `""` — экранирование внутри,
 * литерал закрывается только непарной кавычкой.
 */
function hasClosingQuote(line: string): boolean {
  // Строка считается закрытой, если встретилась непарная кавычка
  // (`""` — экранированная кавычка внутри литерала).
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== '"') continue;
    if (line[i + 1] === '"' && i > 0) {
      i++;
      continue;
    }
    return true;
  }
  return false;
}
