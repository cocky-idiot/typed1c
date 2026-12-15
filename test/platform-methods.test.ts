import { test } from "node:test";
import assert from "node:assert/strict";
import { membersOf } from "../src/lsp/completion.js";
import * as T from "../src/types/types.js";
import { PLATFORM_METHODS } from "../src/checker/platform-methods-data.js";
import { methodsFor } from "../src/checker/platform.js";

test("данные синтакс-помощника: у Структуры 5 методов", () => {
  const m = Object.keys(PLATFORM_METHODS["Структура"]!.methods);
  assert.deepEqual(m.sort(), ["Вставить", "Количество", "Очистить", "Свойство", "Удалить"]);
  assert.equal(PLATFORM_METHODS["Структура"]!.en, "Structure");
  assert.equal(PLATFORM_METHODS["Структура"]!.methods["Количество"]!.ret, "Число");
});

test("подсказки Структуры: поля + полный набор методов платформы в написании 1С", () => {
  const t: T.Type = { kind: "Struct", fields: new Map([["жопы", { name: "Жопы", key: "жопы", type: T.ANY, optional: false }]]) };
  const labels = membersOf(t).map((x) => x.label);
  for (const m of ["Жопы", "Вставить", "Количество", "Очистить", "Свойство", "Удалить"]) {
    assert.ok(labels.includes(m), m + " в " + labels.join(","));
  }
});

test("подсказки ТаблицыЗначений: ~19 методов в написании 1С", () => {
  const t: T.Type = { kind: "Collection", name: "ТаблицаЗначений" };
  const labels = membersOf(t).map((x) => x.label);
  for (const m of ["Добавить", "НайтиСтроки", "ВыгрузитьКолонку", "ЗаполнитьЗначения", "СкопироватьКолонки", "ВыбратьСтроку", "Сортировать"]) {
    assert.ok(labels.includes(m), m + " в " + labels.join(","));
  }
  assert.ok(labels.length >= 19, String(labels.length));
});

test("methodsFor(ТаблицаЗначений) знает полный список + ручные методы", () => {
  const keys = [...methodsFor({ kind: "Collection", name: "ТаблицаЗначений" }).keys()];
  for (const k of ["найтистроки", "заполнитьзначения", "выгрузитьколонку", "сортировать", "скопироватьколонки"]) {
    assert.ok(keys.includes(k), k);
  }
});
