// Демо типизации запросов в Playground (без выгрузки конфигурации).
//
// Имитация деклараций `tsl decls` на минимуме объектов: справочник
// Номенклатура, документ ЗаказКлиента и ТЧ Товары. Этого хватает, чтобы
// показать, как из текста запроса выводятся типы колонок.

import { parseQuery } from "../dist/src/tooling/query.js";

const str = { kind: "primitive", name: "Строка" };
const num = { kind: "primitive", name: "Число" };
const date = { kind: "primitive", name: "Дата" };
const bool = { kind: "primitive", name: "Булево" };

const ref = (name) => ({ kind: "ref", ref: name });

const TABLES = {
  "справочник.номенклатура": new Map([
    ["артикул", str],
    ["наименование", str],
    ["видноменклатуры", ref("СправочникСсылка.ВидыНоменклатуры")],
    ["вес", num],
  ]),
  "документ.заказклиента": new Map([
    ["партнер", ref("СправочникСсылка.Партнеры")],
    ["дата", date],
    ["суммадокумента", num],
    ["проведен", bool],
    ["ссылка", ref("ДокументСсылка.ЗаказКлиента")],
  ]),
  "документ.заказклиента.товары": new Map([
    ["номенклатура", ref("СправочникСсылка.Номенклатура")],
    ["количество", num],
    ["цена", num],
    ["сумма", num],
  ]),
};

const REF_FIELDS = {
  "справочникссылка.номенклатура": TABLES["справочник.номенклатура"],
  "документссылка.заказклиента": TABLES["документ.заказклиента"],
  "справочникссылка.видыноменклатуры": new Map([["наименование", str]]),
  "справочникссылка.партнеры": new Map([["наименование", str]]),
};

/** Модель метаданных для парсера запросов (как `tsl queries --decls`). */
export const queryModel = {
  tableColumns: (table) => TABLES[table.toLowerCase()] ?? null,
  refColumns: (r) => REF_FIELDS[r.toLowerCase()] ?? null,
};

/** Колонки литерала запроса — для чекера Playground. */
export function queryColumns(text) {
  return parseQuery(text, queryModel);
}

/** Человекочитаемый тип колонки: `СправочникСсылка.Номенклатура`, `Число`. */
export function formatColumnType(t) {
  switch (t.kind) {
    case "primitive":
      return t.name;
    case "ref":
      return t.ref;
    case "dynamic":
      return "Любой";
    case "union":
      return t.members.map(formatColumnType).join(" | ");
  }
}

/** Таблица «колонка → тип» для вставки в страницу. */
export function renderColumnTable(text) {
  const parsed = parseQuery(text, queryModel);
  const rows = parsed.columns
    .map((c) => `<tr><td>${escapeHtml(c.name)}</td><td><code>${escapeHtml(formatColumnType(c.type))}</code></td></tr>`)
    .join("");
  return `<table class="query-columns"><thead><tr><th>Колонка</th><th>Тип</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
