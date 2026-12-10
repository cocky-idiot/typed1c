import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { check } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";

function errors(src: string): string[] {
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false }, diagnostics);
  return diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message);
}

const HEADER = `Тип СтрокаЗаказа = Структура<{ Количество: Число, Цена: Число, Скидка?: Число }>;\n`;

test("опциональное поле сужается проверкой <> Неопределено", () => {
  const src =
    HEADER +
    `Функция F(С: СтрокаЗаказа): Число
	Если С.Скидка <> Неопределено Тогда
		Возврат С.Цена * (1 - С.Скидка / 100);
	КонецЕсли;
	Возврат С.Цена;
КонецФункции`;
  assert.deepEqual(errors(src), []);
});

test("тернарник сужает ветви, результат без Неопределено", () => {
  const src =
    HEADER +
    `Функция F(С: СтрокаЗаказа): Число
	Скидка: Число = ?(С.Скидка = Неопределено, 0, С.Скидка);
	Возврат С.Цена * (1 - Скидка / 100);
КонецФункции`;
  assert.deepEqual(errors(src), []);
});

test("непроверенное опциональное поле даёт ошибку", () => {
  const src =
    HEADER +
    `Функция F(С: СтрокаЗаказа): Число
	Возврат С.Цена * (1 - С.Скидка / 100);
КонецФункции`;
  assert.ok(errors(src).some((m) => m.includes("Число | Неопределено")));
});

test("сужение по путям действует только в ветке условия", () => {
  const src =
    HEADER +
    `Функция F(С: СтрокаЗаказа): Число
	Если С.Скидка <> Неопределено Тогда
		Сообщить(С.Скидка / 100);
	КонецЕсли;
	Возврат С.Скидка;
КонецФункции`;
  const e = errors(src);
  // За пределами If поле снова `Число | Неопределено` — возврат несовместим.
  assert.ok(e.some((m) => m.includes("возвращаемое значение")));
});
