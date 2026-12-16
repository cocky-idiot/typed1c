import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { Checker } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";
import { methodsFor } from "../src/checker/platform.js";

function run(src: string, strict = false) {
  const { file } = parse("t.tsl", src);
  const diagnostics = new DiagnosticBag();
  new Checker(diagnostics, { strict, compat: !strict, returnCheck: "off" }).checkModule(file);
  return diagnostics.items;
}

test("ТаблицаЗначений.Колонки.Добавить(…) — без W3081 (полный состав из синтакс-помощника)", () => {
  const src = `Процедура П()
	ТабЗнКоманды = Новый ТаблицаЗначений;
	ТабЗнКоманды.Колонки.Добавить("Идентификатор");
	ТабЗнКоманды.Колонки.Добавить("Использование");
	ТабЗнКоманды.Колонки.Добавить("Представление");
КонецПроцедуры`;
  assert.deepEqual(run(src).map((d) => `${d.code} ${d.message}`), []);
  assert.deepEqual(run(src, true).map((d) => d.code), []);
});

test("methodsFor(КоллекцияКолонок): Добавить/Вставить/Удалить/Найти/Получить", () => {
  const keys = [...methodsFor({ kind: "Collection", name: "КоллекцияКолонок" }).keys()];
  for (const k of ["добавить", "вставить", "удалить", "найти", "получить", "сдвинуть", "индекс", "количество"]) {
    assert.ok(keys.includes(k), k + " в " + keys.join(","));
  }
});
