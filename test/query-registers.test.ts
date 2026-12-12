import { test } from "node:test";
import assert from "node:assert/strict";
import type { ColumnType, MetadataModel } from "../src/tooling/query.js";
import { parseBatch, parseQuery } from "../src/tooling/query.js";
import { virtualTables } from "../src/tooling/virtual-tables.js";
import type { RegisterInfo } from "../src/tooling/generate.js";

/** Регистры в модели: как `#1c РегистрНакопления.X.Остатки = …`. */
function registerModel(tables: Record<string, Record<string, ColumnType>>): MetadataModel {
  return {
    tableColumns: (t) => {
      const key = Object.keys(tables).find((k) => k.toLowerCase() === t.toLowerCase());
      return key ? new Map(Object.entries(tables[key]!).map(([k, v]) => [k.toLowerCase(), v])) : null;
    },
    refColumns: () => null,
  };
}

const ref = (name: string): ColumnType => ({ kind: "ref", ref: name });
const num: ColumnType = { kind: "primitive", name: "Число" };
const date: ColumnType = { kind: "primitive", name: "Дата" };

test("виртуальные таблицы: состав колонок по типу регистра", () => {
  const info: RegisterInfo = {
    kind: "AccumulationRegisters",
    balance: true,
    periodicity: null,
    dimensions: [{ name: "Номенклатура", type: { kind: "ref", ref: "Catalog.Номенклатура" }, tabularParts: [] }],
    // Несуммируемый ресурс (`Summ` = false) — имя в ВТ не меняется.
    resources: [{ name: "Количество", type: { kind: "primitive", type: "Число" }, tabularParts: [], balance: false }],
  };
  const tables = virtualTables("AccumulationRegisters", "X", info);
  const names = tables.map((t) => t.table.split(".").slice(2).join("."));
  assert.deepEqual(names, ["Остатки", "Обороты", "ОстаткиИОбороты"]);
  const остатки = tables[0]!.columns.map((c) => c.name);
  assert.ok(остатки.includes("Номенклатура"));
  assert.ok(!остатки.includes("Период"), "Остатки без Периода");
  const обороты = tables[1]!.columns.map((c) => c.name);
  for (const f of ["Период", "КоличествоПриход", "КоличествоРасход", "КоличествоОборот"]) {
    assert.ok(обороты.includes(f), f);
  }
  const итоги = tables[2]!.columns.map((c) => c.name);
  for (const f of ["КоличествоНачальныйОстаток", "КоличествоКонечныйОстаток"]) {
    assert.ok(итоги.includes(f), f);
  }
});

test("виртуальные таблицы: оборотный регистр без Остатки/ОстаткиИОбороты", () => {
  const info: RegisterInfo = {
    kind: "AccumulationRegisters",
    balance: false,
    periodicity: null,
    dimensions: [],
    resources: [{ name: "Сумма", type: { kind: "primitive", type: "Число" }, tabularParts: [] }],
  };
  assert.deepEqual(
    virtualTables("AccumulationRegisters", "X", info).map((t) => t.table),
    ["РегистрНакопления.X.Обороты"],
  );
});

test("виртуальные таблицы: непериодический регистр сведений — только СрезПоследних", () => {
  const info: RegisterInfo = { kind: "InformationRegisters", periodicity: null, dimensions: [], resources: [] };
  assert.deepEqual(
    virtualTables("InformationRegisters", "X", info).map((t) => t.table),
    ["РегистрСведений.X.СрезПоследних"],
  );
});

test("запрос по виртуальной таблице: типы измерений и ресурсов", () => {
  const model = registerModel({
    "РегистрНакопления.ТоварыНаСкладах.Остатки": {
      Номенклатура: ref("СправочникСсылка.Номенклатура"),
      Количество: num,
    },
    "РегистрНакопления.ТоварыНаСкладах.Обороты": {
      Номенклатура: ref("СправочникСсылка.Номенклатура"),
      КоличествоПриход: num,
      Период: date,
    },
  });
  const q = `ВЫБРАТЬ
      Т.Номенклатура КАК Номенклатура,
      Т.Количество КАК Количество
    ИЗ РегистрНакопления.ТоварыНаСкладах.Остатки(&Дата, ) КАК Т`;
  const r = parseQuery(q, model);
  assert.deepEqual(r.columns.map((c) => [c.name, c.type]), [
    ["Номенклатура", ref("СправочникСсылка.Номенклатура")],
    ["Количество", num],
  ]);

  const q2 = "ВЫБРАТЬ Т.Период КАК П, Т.КоличествоПриход КАК П1 ИЗ РегистрНакопления.ТоварыНаСкладах.Обороты(&Н, &К, , ) КАК Т";
  const r2 = parseQuery(q2, model);
  assert.deepEqual(r2.columns.map((c) => c.type), [date, num]);
});

test("разыменование через ссылку: Т.Склад.Наименование", () => {
  const model: MetadataModel = {
    tableColumns: (t) =>
      t.toLowerCase() === "регистрнакопления.x.остатки"
        ? new Map([["склад", ref("СправочникСсылка.Склады")]])
        : null,
    refColumns: (r) =>
      r.toLowerCase() === "справочникссылка.склады"
        ? new Map([["наименование", { kind: "primitive", name: "Строка" }]])
        : null,
  };
  const r = parseQuery("ВЫБРАТЬ Т.Склад.Наименование КАК С ИЗ РегистрНакопления.X.Остатки КАК Т", model);
  assert.deepEqual(r.columns[0]!.type, { kind: "primitive", name: "Строка" });
});

test("parseBatch: типы временных таблиц пакета", () => {
  const model = registerModel({
    "РегистрНакопления.X.Остатки": { Номенклатура: ref("СправочникСсылка.Номенклатура"), Количество: num },
  });
  const r = parseBatch(
    `ВЫБРАТЬ Т.Номенклатура КАК Номенклатура, Т.Количество КАК Количество
       ПОМЕСТИТЬ ВТ ИЗ РегистрНакопления.X.Остатки КАК Т;
     ВЫБРАТЬ ВТ.Номенклатура КАК Номенклатура, ВТ.Количество КАК Количество ИЗ ВТ КАК ВТ`,
    model,
  );
  assert.deepEqual(r.intoTables.get("вт")?.map((c) => c.name), ["номенклатура", "количество"]);
});

test("суммируемый ресурс: в ВТ имя получает суффикс", () => {
  const info: RegisterInfo = {
    kind: "AccumulationRegisters",
    balance: true,
    periodicity: null,
    dimensions: [],
    // «Сумма» с суммированием: в `Остатки` это `СуммаОстаток` (сверено с платформой).
    resources: [
      { name: "Сумма", type: { kind: "primitive", type: "Число" }, tabularParts: [], balance: true },
      { name: "СуммаРегл", type: { kind: "primitive", type: "Число" }, tabularParts: [], balance: true },
    ],
  };
  const tables = virtualTables("AccumulationRegisters", "X", info);
  const остатки = tables[0]!.columns.map((c) => c.name);
  assert.ok(остатки.includes("СуммаОстаток"));
  // `СуммаРегл` — суммируемый, но не вида «Сумма…»: в `Остатки` его нет
  // (на платформе `СуммаРеглОстаток` тоже нет — проверено `validate`).
  assert.ok(!остатки.includes("СуммаРеглОстаток"));
  assert.ok(!остатки.includes("Сумма"), "голого «Сумма» в Остатки нет");
  assert.ok(!остатки.includes("СуммаРегл"));
  const обороты = tables[1]!.columns.map((c) => c.name);
  assert.ok(обороты.includes("СуммаПриход"));
  assert.ok(обороты.includes("СуммаОборот"));
  assert.ok(обороты.includes("СуммаРеглПриход"));
});

test("запрос по ВТ: суммируемый ресурс тоже выводится", () => {
  const model = registerModel({
    "РегистрНакопления.РасчетыСПоставщиками.Остатки": {
      АналитикаУчетаПоПартнерам: ref("СправочникСсылка.КлючиАналитики"),
      СуммаОстаток: num,
    },
  });
  const q = `ВЫБРАТЬ Ост.СуммаОстаток КАК С, Ост.АналитикаУчетаПоПартнерам КАК А
           ИЗ РегистрНакопления.РасчетыСПоставщиками.Остатки(, ) КАК Ост`;
  const r = parseQuery(q, model);
  assert.deepEqual(
    r.columns.map((c) => [c.name, c.type]),
    [
      ["С", num],
      ["А", ref("СправочникСсылка.КлючиАналитики")],
    ],
  );
});
