import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { check } from "../src/checker/checker.js";
import { emit } from "../src/codegen/emitter.js";
import { DiagnosticBag } from "../src/diagnostics.js";

function compile(src: string) {
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false }, diagnostics);
  return { diagnostics, bsl: diagnostics.hasErrors ? "" : emit(file).bsl };
}

function errors(src: string): string[] {
  return compile(src).diagnostics.items
    .filter((d) => d.severity === "error")
    .map((d) => d.message);
}

test("вложенная функция выносится как Внешняя_Вложенная", () => {
  const src = `Тип Стр = Структура<{ Цена: Число }>;
Функция Сумма(Заказ: Массив<Стр>): Число
	Функция ПоСтр(Акк: Число, С: Стр): Число
		Возврат Акк + С.Цена;
	КонецФункции
	Возврат Заказ.Свернуть(ПоСтр, 0);
КонецФункции`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /Функция Сумма\(Заказ\)/);
  assert.match(bsl, /Функция __Сумма_ПоСтр\(Акк, С\)/);
  assert.match(bsl, /__Сумма_ПоСтр\(_tsl_1, _tsl_2\)/);
  // Вложенного объявления внутри функции быть не должно.
  assert.doesNotMatch(bsl, /Функция ПоСтр\(/);
});

test("вызовы вложенной функции в теле переименованы", () => {
  const src = `Процедура P()
	Функция Удвоить(X: Число): Число
		Возврат X * 2;
	КонецФункции
	Y: Число = Удвоить(3);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /Y = __P_Удвоить\(3\);/);
  assert.match(bsl, /Функция __P_Удвоить\(X\)/);
});

test("захват внешней переменной — контекст-объект", () => {
  const src = `Процедура P(Заказ: Массив<Число>, Ставка: Число)
	Функция СНДС(Акк: Число, Ч: Число): Число
		Возврат Акк + Ч * Ставка;
	КонецФункции
	Р = Заказ.Свернуть(СНДС, 0);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /Функция __P_СНДС\(Акк, Ч, __Контекст\)/);
  assert.match(bsl, /__P_СНДС\(Р, _tsl_1, Новый Структура\("Ставка", Ставка\)\)/);
  assert.match(bsl, /Возврат Акк \+ Ч \* __Контекст\.Ставка;/);
});

test("локальные переменные вложенной функции допустимы", () => {
  const src = `Процедура P()
	Функция Два(X: Число): Число
		В: Число = X * 2;
		Возврат В;
	КонецФункции
	Y = Два(1);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("несколько вложенных функций с одинаковым именем уникализируются", () => {
  const src = `Процедура A()
	Функция Ф(X: Число): Число
		Возврат X;
	КонецФункции
	Y = Ф(1);
КонецПроцедуры
Процедура B()
	Функция Ф(X: Число): Число
		Возврат X;
	КонецФункции
	Z = Ф(2);
КонецПроцедуры`;
  const bsl = compile(src).bsl;
  assert.match(bsl, /Функция __A_Ф\(/);
  assert.match(bsl, /Функция __B_Ф\(/);
});

test("одноимённые процедура и функция на модуле — ошибка E3080", () => {
  const src = `Процедура ХЗ(Заказ: Массив<Число>)
	Сумма = Заказ.Количество();
КонецПроцедуры
ХЗ = (числа: Массив<Число>) => числа.Map((x) => x * x);`;
  assert.ok(errors(src).some((m) => m.includes("Повторное объявление")));
});

test("одноимённые функция и процедура — тоже ошибка", () => {
  const src = `Функция А(X: Число): Число
	Возврат X;
КонецФункции
Процедура А(X: Число)
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => m.includes("Повторное объявление")));
});

test("голая стрелочная форма и обычная функция с разными именами — ок", () => {
  const src = `Процедура А(X: Число)
КонецПроцедуры
Набор = (числа: Массив<Число>) => числа.Map((x) => x * x);`;
  assert.deepEqual(errors(src), []);
});
