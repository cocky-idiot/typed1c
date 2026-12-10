import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parse } from "../src/parser/parser.js";
import { check } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";

// Фикстура лежит в исходниках (не копируется в dist сборкой).
const DECLS = readFileSync(
  join(fileURLToPath(new URL(".", import.meta.url)), "../../test/fixtures/decls-small.tsl"),
  "utf8",
);

function checkCombined(userCode: string) {
  const { file, diagnostics } = parse("t.tsl", userCode + "\n" + DECLS);
  check(file, { strict: false }, diagnostics);
  return diagnostics;
}

test("декларации из конфигурации генерируют типы и привязки #1c", () => {
  assert.match(DECLS, /^#1c СправочникСсылка\.Номенклатура = НоменклатураСсылка;$/m);
  assert.match(DECLS, /Тип НоменклатураСсылка = Структура<\{/);
});

test("реквизиты справочника проверяются по типу", () => {
  const d = checkCombined(`Процедура P(Н: СправочникСсылка.Номенклатура)
	А: Строка = Н.Артикул;
	Плохо: Число = Н.Артикул;
КонецПроцедуры`);
  const errors = d.items.filter((x) => x.severity === "error");
  assert.equal(errors.length, 1, errors.map((e) => e.message).join(" | "));
  assert.match(errors[0]!.message, /Число.*Строка/);
});

test("несуществующий реквизит — ошибка", () => {
  const d = checkCombined(`Процедура P(Н: СправочникСсылка.Номенклатура)
	Х = Н.ТакогоРеквизитаНет;
КонецПроцедуры`);
  assert.ok(d.items.some((x) => x.severity === "error" && x.message.includes("не содержит")));
});

test("перечисление: значения и их поля проверяются", () => {
  const d = checkCombined(`Процедура P()
	Значение = Перечисления.ВариантыОбеспечения.Отгрузить;
	Имя: Строка = Значение.Имя;
	Плохо: Число = Значение.Имя;
	Нет = Перечисления.ВариантыОбеспечения.НетТакогоЗначения;
КонецПроцедуры`);
  const errs = d.items.filter((x) => x.severity === "error");
  assert.equal(errs.length, 2, errs.map((e) => e.message).join(" | "));
  assert.ok(errs.some((m) => /Число.*Строка/.test(m.message)));
  assert.ok(errs.some((m) => /не содержит/.test(m.message)));
});

test("рекурсивные ссылки между структурами не зацикливаются", () => {
  const src = `Тип А = Структура<{ Поле: Б }>;
Тип Б = Структура<{ Поле: А }>;
Процедура P(X: А)
КонецПроцедуры`;
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false }, diagnostics);
  assert.equal(diagnostics.errorCount, 0);
});
