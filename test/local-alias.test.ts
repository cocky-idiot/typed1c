import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { check } from "../src/checker/checker.js";
import { emit } from "../src/codegen/emitter.js";
import { DiagnosticBag } from "../src/diagnostics.js";

function run(src: string): DiagnosticBag {
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false }, diagnostics);
  return diagnostics;
}

const SRC = `Тип Заказ = Массив<Число>;

Функция Ф(З: Заказ)
	Тип ИнлайнЧисло = Число;
	Р: ИнлайнЧисло = 0;
	Возврат Р;
КонецФункции

Процедура P()
	Тип Локальная = Структура<{ А: Число }>;
	S: Локальная = Новый Структура("А", 1);
	X: Число = S.А;
КонецПроцедуры`;

test("локальный псевдоним типа разбирается и используется в аннотации", () => {
  assert.deepEqual(run(SRC).items, []);
});

test("локальный псевдоним типа стирается в .bsl", () => {
  const { file } = parse("t.tsl", SRC);
  const bsl = emit(file).bsl;
  assert.doesNotMatch(bsl, /Тип\s+ИнлайнЧисло/);
  assert.doesNotMatch(bsl, /Тип\s+Локальная/);
  assert.match(bsl, /Функция Ф\(З\)/);
  assert.match(bsl, /Р = 0;/);
});

test("локальный псевдоним проверяет типы полей", () => {
  const src = `Процедура P()
	Тип Локальная = Структура<{ А: Число }>;
	S: Локальная = Новый Структура("А", 1);
	X: Строка = S.А;
КонецПроцедуры`;
  assert.ok(run(src).items.some((d) => d.code === "E3000"));
});
