// Типы в позиции курсора из чекера (для hover): выборка/результат запроса
// и их колонки получают точный тип, который не выводится из объявлений имён.
//
// Чекер передаёт тип каждого выражения через `onType`; повторный проход по
// документу (тот же разбор, что для диагностики) собирает наблюдения, и мы
// берём самое узкое выражение, содержащее курсор.

import type * as A from "../ast/nodes.js";
import type { Span } from "../ast/span.js";
import type { Type } from "../types/types.js";
import { typeToString } from "../types/types.js";
import { DiagnosticBag } from "../diagnostics.js";
import { Checker } from "../checker/checker.js";
import type { ColumnType } from "../tooling/query.js";

export interface TypeAtOffset {
  /** Текст под курсором (идентификатор/поле) или текст выражения. */
  text: string;
  type: string;
  span: Span;
}

export interface Observation {
  span: Span;
  type: Type;
}

export interface QueryTypeAtOffsetOptions {
  strict: boolean;
  moduleName: string;
  /** Мягкие проверки обычного 1С-кода (как `tsl check --compat`). */
  compat?: boolean;
  /** Разбор текста запроса; без него колонки литералов не типизируются. */
  queryColumns?: (text: string) => { columns: { name: string; type: ColumnType }[] };
}

/**
 * Повторный проход чекера с записью типов; возвращает наблюдения.
 * Разбор документа уже выполнен — здесь только проверка типов.
 */
export function collectObservations(file: A.SourceFile, options: QueryTypeAtOffsetOptions): Observation[] {
  const observations: Observation[] = [];
  const bag = new DiagnosticBag();
  new Checker(bag, {
    strict: options.strict,
    compat: options.compat,
    returnCheck: "off",
    moduleName: options.moduleName,
    queryColumns: options.queryColumns,
    onType: (span, type) => observations.push({ span, type }),
  }).checkModule(file);
  return observations;
}

/**
 * Наблюдение под курсором. При равенстве размеров побеждает то, что начинается
 * позже (поле `Выборка.Поле` важнее, чем всё выражение целиком).
 */
export function typeAtOffset(source: string, observations: Observation[], offset: number): TypeAtOffset | null {
  let best: Observation | null = null;
  let bestSize = Number.POSITIVE_INFINITY;
  for (const o of observations) {
    if (offset < o.span.start.offset || offset > o.span.end.offset) continue;
    const size = o.span.end.offset - o.span.start.offset;
    if (size < bestSize || (size === bestSize && best !== null && o.span.start.offset > best.span.start.offset)) {
      best = o;
      bestSize = size;
    }
  }
  if (!best) return null;
  // Самое информативное — результат запроса/его колонка: берём тип с тех
  // наблюдений, что совпадают по диапазону (тип всего выражения может быть
  // шире).
  const type = typeToString(mostInformative(best, observations, offset));
  // Поле `Выборка.Поле`: показываем только само поле, а не всё выражение.
  const identifier = identifierRangeAt(source, offset);
  if (identifier && identifier.start >= best.span.start.offset && identifier.end <= best.span.end.offset) {
    return { text: identifier.text, type, span: identifier.span };
  }
  const text = source.slice(best.span.start.offset, best.span.end.offset);
  return { text, type, span: best.span };
}

const IDENT_CHAR = /[\p{L}\p{N}_]/u;

/** Идентификатор (или `.Поле`) под курсором — с диапазоном. */
function identifierRangeAt(source: string, offset: number): { text: string; start: number; end: number; span: Span } | null {
  const lineStart = source.lastIndexOf("\n", Math.max(offset - 1, 0)) + 1;
  const lineEndIdx = source.indexOf("\n", offset);
  const lineEnd = lineEndIdx < 0 ? source.length : lineEndIdx;
  const line = source.slice(lineStart, lineEnd);
  const col = offset - lineStart;
  const isIdent = (c: string | undefined): boolean => c !== undefined && IDENT_CHAR.test(c);
  let start = col;
  while (start > 0 && isIdent(line[start - 1])) start--;
  let end = col;
  while (end < line.length && isIdent(line[end])) end++;
  if (start === end) return null;
  // Поле после точки: `Объект.Поле` — показываем только `Поле`.
  if (start > 0 && line[start - 1] === ".") {
    const absStart = lineStart + start;
    const absEnd = lineStart + end;
    return { text: source.slice(absStart, absEnd), start: absStart, end: absEnd, span: spanOf(source, absStart, absEnd) };
  }
  const absStart = lineStart + start;
  const absEnd = lineStart + end;
  return { text: source.slice(absStart, absEnd), start: absStart, end: absEnd, span: spanOf(source, absStart, absEnd) };
}

/**
 * Самый узкий тип среди наблюдений с тем же диапазоном (кроме `Любой`) —
 * у компилятора может быть записано одно и то же выражение несколько раз
 * (отдельное наблюдение поля перекрывается общим типа выражения).
 */
function mostInformative(best: Observation, observations: Observation[], offset: number): Type {
  if (best.type.kind !== "Any") return best.type;
  const size = best.span.end.offset - best.span.start.offset;
  for (const o of observations) {
    if (o.type.kind === "Any") continue;
    if (o.span.end.offset - o.span.start.offset !== size) continue;
    if (offset < o.span.start.offset || offset > o.span.end.offset) continue;
    return o.type;
  }
  return best.type;
}

/** Диапазон [start, end) → Span (1-based строки/столбцы). */
function spanOf(source: string, start: number, end: number): Span {
  const before = source.slice(0, start);
  const line = (before.match(/\n/g) ?? []).length + 1;
  const lineStart = before.lastIndexOf("\n") + 1;
  const column = start - lineStart + 1;
  const flat = source.slice(start, end);
  const nl = flat.indexOf("\n");
  const endLine = nl < 0 ? line : line + (flat.match(/\n/g) ?? []).length;
  const lastFlat = nl < 0 ? flat : flat.slice(flat.lastIndexOf("\n") + 1);
  const endColumn = nl < 0 ? column + flat.length : lastFlat.length + 1;
  return {
    file: "",
    start: { line, column, offset: start },
    end: { line: endLine, column: endColumn, offset: end },
  };
}
