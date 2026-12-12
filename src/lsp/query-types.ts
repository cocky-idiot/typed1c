// Декларации типов запросов для модуля (LSP: генерация `ТекстЗапроса<…>`).
//
// Для литералов `Запрос.Текст = "ВЫБРАТЬ …"` с вычислимыми колонками
// предлагаются `Тип ТекстЗапроса_<Модуль>_<Строка> = ТекстЗапроса<…>` и
// метка `#1c` — их достаточно вставить в начало модуля, чтобы чекер начал
// проверять поля выборки; строка `Запрос.Текст = "…"` заменяется ссылкой на
// метку отдельным действием.

import type { QueryWithTypes } from "../checker/checker.js";
import { renderQueryTypeAlias } from "../tooling/query.js";
export interface InsertEdit {
  /** 0-based строка вставки. */
  line: number;
  /** 0-based столбец вставки. */
  character: number;
  text: string;
}

export interface QueryTypeEdit extends InsertEdit {
  title: string;
}

/** Имя метки — как его вычисляет чекер: `<Модуль>_<строка>`. */
export function queryLabelFor(moduleName: string, line: number): string {
  const base = moduleName.split(/[\\/]/).pop() ?? "Модуль";
  const safe = base.replace(/\.[^.]+$/, "").replace(/[^A-Za-zА-Яа-яЁё0-9_]/g, "_");
  return `ТекстЗапроса_${safe}_${line}`;
}

/**
 * Одна вставка: все отсутствующие декларации запросов модуля.
 * `existing` — имена уже объявленных типов (нижний регистр).
 */
export function queryTypeDeclarations(
  queries: QueryWithTypes[],
  moduleName: string,
  existing: Set<string>,
): QueryTypeEdit[] {
  const blocks: string[] = [];
  const seen = new Set<string>();
  for (const q of queries) {
    // Тип есть только у запросов хотя бы с одной колонкой известного типа.
    if (!q.columns.some((c) => c.type.kind !== "dynamic")) continue;
    if (q.columns.length === 0) continue;
    const label = queryLabelFor(moduleName, q.span.start.line);
    if (existing.has(label.toLowerCase()) || seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    blocks.push(renderQueryTypeAlias(label, q.columns) + `\n#1c ${label} = ${label};`);
  }
  if (blocks.length === 0) return [];
  return [
    {
      title: `Дописать типы запросов: ${blocks.length} (ТекстЗапроса<…>)`,
      line: 0,
      character: 0,
      text: blocks.join("\n\n") + "\n",
    },
  ];
}
