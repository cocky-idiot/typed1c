import { test } from "node:test";
import assert from "node:assert/strict";
import * as T from "../src/types/types.js";

const NOT_GENERATED =
  "данные платформенных методов не сгенерированы — выполните: npm run platform:methods (или npm run build)";

/** Модули, зависящие от сгенерированных данных платформы (dynamic — чтобы дать понятное сообщение). */
async function loadRuntime() {
  try {
    const data = await import("../src/checker/platform-methods-data.js");
    const completion = await import("../src/lsp/completion.js");
    const platform = await import("../src/checker/platform.js");
    return {
      PLATFORM_METHODS: (data as { PLATFORM_METHODS: Record<string, { en: string; methods: Record<string, { en: string; ret: string; params: { name: string; type: string; optional: boolean }[] }> }> }).PLATFORM_METHODS,
      membersOf: completion.membersOf,
      methodsFor: platform.methodsFor,
    };
  } catch (e) {
    if (String((e as Error).message).includes("platform-methods-data") || (e as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND") {
      assert.fail(NOT_GENERATED);
    }
    throw e;
  }
}


test("данные синтакс-помощника: у Структуры 5 методов", async () => {
  const m = Object.keys((await loadRuntime()).PLATFORM_METHODS["Структура"]!.methods);
  assert.deepEqual(m.sort(), ["Вставить", "Количество", "Очистить", "Свойство", "Удалить"]);
  assert.equal((await loadRuntime()).PLATFORM_METHODS["Структура"]!.en, "Structure");
  assert.equal((await loadRuntime()).PLATFORM_METHODS["Структура"]!.methods["Количество"]!.ret, "Число");
});

test("подсказки Структуры: поля + полный набор методов платформы в написании 1С", async () => {
  const { membersOf } = await loadRuntime();
  const t: T.Type = { kind: "Struct", fields: new Map([["жопы", { name: "Жопы", key: "жопы", type: T.ANY, optional: false }]]) };
  const labels = membersOf(t).map((x) => x.label);
  for (const m of ["Жопы", "Вставить", "Количество", "Очистить", "Свойство", "Удалить"]) {
    assert.ok(labels.includes(m), m + " в " + labels.join(","));
  }
});

test("подсказки ТаблицыЗначений: ~19 методов в написании 1С", async () => {
  const { membersOf } = await loadRuntime();
  const t: T.Type = { kind: "Collection", name: "ТаблицаЗначений" };
  const labels = membersOf(t).map((x) => x.label);
  for (const m of ["Добавить", "НайтиСтроки", "ВыгрузитьКолонку", "ЗаполнитьЗначения", "СкопироватьКолонки", "ВыбратьСтроку", "Сортировать"]) {
    assert.ok(labels.includes(m), m + " в " + labels.join(","));
  }
  assert.ok(labels.length >= 19, String(labels.length));
});

test("methodsFor(ТаблицаЗначений) знает полный список + ручные методы", async () => {
  const { methodsFor } = await loadRuntime();
  const keys = [...methodsFor({ kind: "Collection", name: "ТаблицаЗначений" }).keys()];
  for (const k of ["найтистроки", "заполнитьзначения", "выгрузитьколонку", "сортировать", "скопироватьколонки"]) {
    assert.ok(keys.includes(k), k);
  }
});
