import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import type { ColumnType, MetadataModel } from "../src/tooling/query.js";
import { parseQuery, stripQueryDecorations } from "../src/tooling/query.js";
import { buildMetadataModel } from "../src/tooling/query-model.js";
import { extractQueries } from "../src/tooling/query-extract.js";

const FIXTURE = join(fileURLToPath(new URL(".", import.meta.url)), "../../test/fixtures/decls-small.tsl");

/** Модель на фикстуре деклараций + ручные таблицы/ссылки для проверок. */
function model(): MetadataModel {
  const base = buildMetadataModel([FIXTURE]);
  const extra = new Map<string, Map<string, ColumnType>>([
    [
      "справочник.валюты",
      new Map([
        ["валюта", { kind: "primitive", name: "Строка" }],
        ["наименование", { kind: "primitive", name: "Строка" }],
      ]),
    ],
    // Состав полей — как у объекта: стандартные поля (Ссылка/Дата/Проведен/…)
    // подмешивает платформенная модель, здесь — реквизиты документа.
    [
      "документ.заказклиента",
      new Map([
        ["статус", { kind: "ref", ref: "ПеречислениеСсылка.СтатусыЗаказов" }],
        ["дата", { kind: "primitive", name: "Дата" }],
        ["проведен", { kind: "primitive", name: "Булево" }],
        ["ссылка", { kind: "ref", ref: "ДокументСсылка.ЗаказКлиента" }],
      ]),
    ],
    [
      "документ.заказклиента.товары",
      new Map([
        ["номенклатура", { kind: "ref", ref: "СправочникСсылка.Номенклатура" }],
        ["количество", { kind: "primitive", name: "Число" }],
        ["сумма", { kind: "primitive", name: "Число" }],
      ]),
    ],
  ]);
  /** Таблица с ручными доп. полями (стандартные поля основного типа уже есть). */
  return {
    tableColumns: (table) => {
      const norm = table.toLowerCase();
      const columns = new Map(base.tableColumns(table) ?? []);
      for (const [k, v] of extra.get(norm) ?? []) columns.set(k, v);
      return columns.size > 0 ? columns : null;
    },
    refColumns: (ref) => {
      const norm = ref.toLowerCase();
      if (norm.startsWith("документссылка.")) {
        // Ссылка на документ → поля соответствующей таблицы.
        const table = "документ." + norm.slice("документссылка.".length);
        return base.tableColumns(table) ?? extra.get(table.toLowerCase()) ?? null;
      }
      return base.refColumns?.(ref) ?? null;
    },
  };
}

function typeOf(text: string, column: string): ColumnType | undefined {
  const r = parseQuery(text, model());
  return r.columns.find((c) => c.name.toLowerCase() === column.toLowerCase())?.type;
}

function assertType(actual: ColumnType | undefined, expected: ColumnType): void {
  assert.deepEqual(actual, expected);
}

const str = { kind: "primitive", name: "Строка" } as const;
const num = { kind: "primitive", name: "Число" } as const;
const bool = { kind: "primitive", name: "Булево" } as const;

test("одна таблица: псевдоним.реквизит → тип реквизита", () => {
  const t = typeOf(
    "ВЫБРАТЬ Н.Артикул КАК Артикул ИЗ Справочник.Номенклатура КАК Н",
    "Артикул",
  );
  assertType(t, str);
});

test("ссылочный реквизит → СправочникСсылка", () => {
  const t = typeOf(
    "ВЫБРАТЬ Н.ВидНоменклатуры КАК Вид ИЗ Справочник.Номенклатура КАК Н",
    "Вид",
  );
  // `Catalog.X` в декларациях приводится к платформенному имени.
  assertType(t, { kind: "ref", ref: "СправочникСсылка.ВидыНоменклатуры" });
});

test("табличная часть: Справочник.X.ТЧ", () => {
  const t = typeOf(
    "ВЫБРАТЬ Т.Количество КАК Количество ИЗ Документ.ЗаказКлиента.Товары КАК Т",
    "Количество",
  );
  assertType(t, num);
});

test("стандартные поля документа: Ссылка, Дата, Проведен", () => {
  // Явный псевдоним таблицы: в списке колонок (до `ИЗ`) различаем её по нему.
  const q = "ВЫБРАТЬ ЗД.Ссылка КАК С, ЗД.Дата КАК Д, ЗД.Проведен КАК П ИЗ Документ.ЗаказКлиента КАК ЗД";
  const r = parseQuery(q, model());
  const byName = new Map(r.columns.map((c) => [c.name, c.type]));
  assertType(byName.get("С"), { kind: "ref", ref: "ДокументСсылка.ЗаказКлиента" });
  assertType(byName.get("Д"), { kind: "primitive", name: "Дата" });
  assertType(byName.get("П"), bool);
});

test("без КАК имя колонки берётся из последнего сегмента", () => {
  const r = parseQuery(
    "ВЫБРАТЬ Т.Номенклатура, Т.Сумма ИЗ Документ.ЗаказКлиента.Товары КАК Т",
    model(),
  );
  assert.deepEqual(
    r.columns.map((c) => c.name),
    ["Номенклатура", "Сумма"],
  );
});

test("агрегаты: СУММА/КОЛИЧЕСТВО → Число, МАКСИМУМ/МИНИМУМ → тип аргумента", () => {
  const q = `ВЫБРАТЬ
    СУММА(Т.Сумма) КАК Всего,
    КОЛИЧЕСТВО(Т.Номенклатура) КАК Позиций,
    КОЛИЧЕСТВО(*) КАК Всего2,
    МАКСИМУМ(Т.Номенклатура) КАК Посл,
    МИНИМУМ(Т.Номенклатура) КАК Перв
  ИЗ Документ.ЗаказКлиента.Товары КАК Т`;
  const r = parseQuery(q, model());
  const m = new Map(r.columns.map((c) => [c.name, c.type]));
  assertType(m.get("Всего"), num);
  assertType(m.get("Позиций"), num);
  assertType(m.get("Всего2"), num);
  assertType(m.get("Посл"), { kind: "ref", ref: "СправочникСсылка.Номенклатура" });
  assertType(m.get("Перв"), { kind: "ref", ref: "СправочникСсылка.Номенклатура" });
});

test("ВЫРАЗИТЬ(x КАК СТРОКА(n)) → Строка", () => {
  const q = "ВЫБРАТЬ ВЫРАЗИТЬ(Н.Артикул КАК СТРОКА(50)) КАК А ИЗ Справочник.Номенклатура КАК Н";
  assertType(typeOf(q, "А"), str);
});

test("ВЫРАЗИТЬ(x КАК ЧИСЛО(15,2)) → Число", () => {
  const q = "ВЫБРАТЬ ВЫРАЗИТЬ(Н.Артикул КАК ЧИСЛО(15,2)) КАК А ИЗ Справочник.Номенклатура КАК Н";
  assertType(typeOf(q, "А"), num);
});

test("литералы и параметры", () => {
  const q = "ВЫБРАТЬ \"x\" КАК С, 1 КАК Ч, &П КАК П ИЗ Справочник.Номенклатура КАК Н";
  const r = parseQuery(q, model());
  const m = new Map(r.columns.map((c) => [c.name, c.type]));
  assertType(m.get("С"), str);
  assertType(m.get("Ч"), num);
  assertType(m.get("П"), { kind: "dynamic" });
});

test("разыменование: Ссылка.Поле по ссылке на объект", () => {
  // `Catalog.ВидыНоменклатуры` в фикстуре не объявлен → dynamic;
  // но `Ордер.Ссылка` для документа требует документной ссылки.
  const q = `ВЫБРАТЬ З.Ссылка.Статус КАК Статус ИЗ Документ.ЗаказКлиента КАК З`;
  assertType(typeOf(q, "Статус"), { kind: "ref", ref: "ПеречислениеСсылка.СтатусыЗаказов" });
});

test("разыменование через временную таблицу: ВТ.Ссылка.Статус", () => {
  // В модели-фикстуре ТЧ не связана с владельцем (`Ссылка` даёт dynamic),
  // поэтому проверяем сам механизм: `ВТ.Ссылка.Статус` по временной таблице.
  const q = `ВЫБРАТЬ З.Ссылка КАК Ссылка ПОМЕСТИТЬ ВТ ИЗ Документ.ЗаказКлиента КАК З;
    ВЫБРАТЬ ВТ.Ссылка.Статус КАК Статус ИЗ ВТ КАК ВТ`;
  assertType(typeOf(q, "Статус"), { kind: "ref", ref: "ПеречислениеСсылка.СтатусыЗаказов" });
});

test("псевдоним таблицы без КАК", () => {
  const q = "ВЫБРАТЬ Номенклатура.Артикул КАК А ИЗ Справочник.Номенклатура";
  assertType(typeOf(q, "А"), str);
});

test("ВНУТРЕННЕЕ/ЛЕВОЕ СОЕДИНЕНИЕ: псевдонимы всех источников", () => {
  const q = `ВЫБРАТЬ
      З.Ссылка КАК Заказ,
      Т.Номенклатура КАК Номенклатура,
      МАКСИМУМ(Т.Сумма) КАК Сумма
    ИЗ Документ.ЗаказКлиента КАК З
      ЛЕВОЕ СОЕДИНЕНИЕ Документ.ЗаказКлиента.Товары КАК Т
      ПО Т.Ссылка = З.Ссылка
    СГРУППИРОВАТЬ ПО З.Ссылка, Т.Номенклатура`;
  const r = parseQuery(q, model());
  const m = new Map(r.columns.map((c) => [c.name, c.type]));
  assertType(m.get("Заказ"), { kind: "ref", ref: "ДокументСсылка.ЗаказКлиента" });
  assertType(m.get("Номенклатура"), { kind: "ref", ref: "СправочникСсылка.Номенклатура" });
  assertType(m.get("Сумма"), num);
});

test("временная таблица: ПОМЕСТИТЬ и последующий запрос по ней", () => {
  const q = `ВЫБРАТЬ З.Ссылка КАК Заказ, З.Дата КАК Дата ПОМЕСТИТЬ ВТ
    ИЗ Документ.ЗаказКлиента КАК З;
    ВЫБРАТЬ ВТ.Заказ КАК Заказ, ВТ.Дата КАК Дата ИЗ ВТ КАК ВТ`;
  const r = parseQuery(q, model());
  const m = new Map(r.columns.map((c) => [c.name, c.type]));
  assertType(m.get("Заказ"), { kind: "ref", ref: "ДокументСсылка.ЗаказКлиента" });
  assertType(m.get("Дата"), { kind: "primitive", name: "Дата" });
});

test("ВЫБРАТЬ РАЗЛИЧНЫЕ и ПЕРВЫЕ", () => {
  const q = "ВЫБРАТЬ РАЗЛИЧНЫЕ ПЕРВЫЕ 10 Н.Артикул КАК А ИЗ Справочник.Номенклатура КАК Н";
  assertType(typeOf(q, "А"), str);
});

test("порядок колонок и имена сохраняются", () => {
  const r = parseQuery(
    "ВЫБРАТЬ Н.Артикул КАК А, Н.Наименование КАК Н2 ИЗ Справочник.Номенклатура КАК Н",
    model(),
  );
  assert.deepEqual(
    r.columns.map((c) => c.name),
    ["А", "Н2"],
  );
});

test("* в списке колонок даёт диагностику", () => {
  const r = parseQuery("ВЫБРАТЬ * ИЗ Справочник.Номенклатура КАК Н", model());
  assert.equal(r.columns.length, 0);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0]!, /\*/);
});

test("неизвестная таблица — колонки Любой, без падения", () => {
  const r = parseQuery("ВЫБРАТЬ Х.Поле КАК П ИЗ Несуществующая.Таблица КАК Х", model());
  assertType(r.columns[0]?.type, { kind: "dynamic" });
});

test("неизвестный реквизит — Любой, без падения", () => {
  const r = parseQuery("ВЫБРАТЬ Н.НетТакого КАК П ИЗ Справочник.Номенклатура КАК Н", model());
  assertType(r.columns[0]?.type, { kind: "dynamic" });
});

test("stripQueryDecorations: многострочный литерал 1С", () => {
  const src = `"ВЫБРАТЬ
  |	Н.Артикул КАК А
  |ИЗ Справочник.Номенклатура КАК Н"`;
  assert.equal(stripQueryDecorations(src), "ВЫБРАТЬ\n\tН.Артикул КАК А\nИЗ Справочник.Номенклатура КАК Н");
});

test("extractQueries: находит все литералы и не режет по внутренним кавычкам", () => {
  const src = [
    "Процедура Тест()",
    '\tЗапрос.Текст = "ВЫБРАТЬ',
    "\t|\tА КАК А",
    '\t|ГДЕ Б ПОДОБНО ""trid: %""";',
    "\t// ВЫБРАТЬ в комментарии",
    '\tЗапрос.Текст = "ВЫБРАТЬ 1 КАК Х";',
    "КонецПроцедуры",
  ].join("\n");
  const qs = extractQueries(src);
  assert.equal(qs.length, 2);
  assert.match(qs[0]!.text, /ПОДОБНО "trid: %"/);
  assert.equal(qs[0]!.line, 2);
  assert.equal(qs[1]!.line, 6);
  assert.match(qs[1]!.text, /ВЫБРАТЬ 1 КАК Х/);
});

test("scalar subquery в списке колонок", () => {
  const q = `ВЫБРАТЬ
      З.Ссылка КАК Заказ,
      (ВЫБРАТЬ МАКСИМУМ(Т.Сумма) ИЗ Документ.ЗаказКлиента.Товары КАК Т) КАК Сумма
    ИЗ Документ.ЗаказКлиента КАК З`;
  assertType(typeOf(q, "Сумма"), num);
});

test("сборка модели: стандартные поля справочника и табличной части", () => {
  const m = buildMetadataModel([FIXTURE]);
  const cols = m.tableColumns("Справочник.Номенклатура");
  assertType(cols?.get("ссылка"), { kind: "ref", ref: "Справочник.Номенклатура" });
  assertType(cols?.get("пометкаудаления"), bool);
  assertType(cols?.get("наименование"), str);
});

test("загрузка деклараций: файл фикстуры читается и содержит таблицу", () => {
  assert.ok(readFileSync(FIXTURE, "utf8").includes("#1c СправочникСсылка.Номенклатура"));
});

test("ВЫБОР КОГДА: тип — объединение ветвей, без ИНАЧЕ добавляется Null", () => {
  const q1 = `ВЫБРАТЬ ВЫБОР КОГДА Н.Артикул = "" ТОГДА "пусто" ИНАЧЕ Н.Артикул КОНЕЦ КАК А
             ИЗ Справочник.Номенклатура КАК Н`;
  assertType(typeOf(q1, "А"), str);

  const q2 = `ВЫБРАТЬ ВЫБОР КОГДА Н.Артикул = "" ТОГДА "пусто" КОНЕЦ КАК А
             ИЗ Справочник.Номенклатура КАК Н`;
  assertType(typeOf(q2, "А"), { kind: "union", members: [str, { kind: "primitive", name: "Null" }] });
});

test("ВЫБОР с разными типами ветвей — объединение", () => {
  const q = `ВЫБРАТЬ ВЫБОР КОГДА Н.Артикул = "" ТОГДА 0 ИНАЧЕ Н.Артикул КОНЕЦ КАК А
             ИЗ Справочник.Номенклатура КАК Н`;
  assertType(typeOf(q, "А"), { kind: "union", members: [num, str] });
});

test("ЕСТЬNULL(x, y) — тип x без Null и y", () => {
  const q = `ВЫБРАТЬ ЕСТЬNULL(Т.Количество, 0) КАК К
             ИЗ Документ.ЗаказКлиента.Товары КАК Т`;
  assertType(typeOf(q, "К"), num);
});

test("ЕСТЬNULL(неизвестное поле, 0) — остаётся «Любой»", () => {
  // Неизвестный член даёт Любой; ЕСТЬNULL не подменяет его на Число —
  // иначе ошибка поля выборки была бы замаскирована.
  const q = `ВЫБРАТЬ ЕСТЬNULL(Т.НетПоля, 0) КАК К
             ИЗ Документ.ЗаказКлиента.Товары КАК Т`;
  assertType(typeOf(q, "К"), { kind: "dynamic" });
});

test("extractQueries: закомментированный запрос не извлекается", () => {
  const src = [
    "Процедура P()",
    '\t//Запрос.Текст = "ВЫБРАТЬ',
    "\t//               |\tСписание.Ссылка КАК Списание",
    '\t//               |ИЗ Документ.СписаниеЗадолженности КАК Списание";',
    '\tЗапрос.Текст = "ВЫБРАТЬ 1 КАК Х";',
    "КонецПроцедуры",
  ].join("\n");
  const qs = extractQueries(src);
  assert.equal(qs.length, 1, JSON.stringify(qs));
  assert.equal(qs[0]!.line, 5);
});

test("ЗНАЧЕНИЕ(Справочник.X.ПустаяСсылка) → тип ссылки", () => {
  const q = "ВЫБРАТЬ ЗНАЧЕНИЕ(Справочник.Номенклатура.ПустаяСсылка) КАК П ИЗ Справочник.Номенклатура КАК Н";
  assertType(typeOf(q, "П"), { kind: "ref", ref: "СправочникСсылка.Номенклатура" });
});

test("ЗНАЧЕНИЕ(Документ.X.ПустаяСсылка) → ДокументСсылка", () => {
  const q = "ВЫБРАТЬ ЗНАЧЕНИЕ(Документ.ЗаказКлиента.ПустаяСсылка) КАК П ИЗ Документ.ЗаказКлиента КАК З";
  assertType(typeOf(q, "П"), { kind: "ref", ref: "ДокументСсылка.ЗаказКлиента" });
});

test("ЗНАЧЕНИЕ(Перечисление.X.Значение) → тип значения перечисления", () => {
  const q = "ВЫБРАТЬ ЗНАЧЕНИЕ(Перечисление.СтатусыЗаказов.Новый) КАК П ИЗ Справочник.Номенклатура КАК Н";
  assertType(typeOf(q, "П"), { kind: "ref", ref: "Перечисления.СтатусыЗаказов" });
});

test("ЕСТЬNULL(Ссылка, ЗНАЧЕНИЕ(…)) — объединение ссылок", () => {
  // `Н.Ссылка` — стандартное поле справочника (`Справочник.Номенклатура`),
  // `ЗНАЧЕНИЕ(...)` — `СправочникСсылка.Номенклатура`: две формы одной ссылки.
  const q = `ВЫБРАТЬ ЕСТЬNULL(Н.Ссылка, ЗНАЧЕНИЕ(Справочник.Номенклатура.ПустаяСсылка)) КАК П
             ИЗ Справочник.Номенклатура КАК Н`;
  const t = typeOf(q, "П");
  assert.equal(t?.kind, "union");
  const refs = t && t.kind === "union" ? t.members.map((m) => (m.kind === "ref" ? m.ref.toLowerCase() : m.kind)) : [];
  assert.ok(
    refs.some((r) => r.includes("номенклатура")),
    JSON.stringify(t),
  );
});

test("ИСТИНА/ЛОЖЬ в запросе — Булево", () => {
  const q = `ВЫБРАТЬ ВЫБОР КОГДА Н.Вес > 0 ТОГДА ИСТИНА ИНАЧЕ ЛОЖЬ КОНЕЦ КАК Е
             ИЗ Справочник.Номенклатура КАК Н`;
  assertType(typeOf(q, "Е"), bool);
});
