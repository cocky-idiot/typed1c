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
  return compile(src).diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message);
}

test("стрелочная функция на уровне модуля компилируется в обычную", () => {
  const src = `Функция Кв(X: Число): Число => X * X;
Процедура P()
	Y: Число = Кв(3);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /Функция Кв\(X\)/);
  assert.match(bsl, /Возврат X \* X;/);
});

test("стрелочная функция в теле выносится с префиксом", () => {
  const src = `Функция Сумма(Числа: Массив<Число>): Число
	Функция Плюс(Акк: Число, Ч: Число): Число => Акк + Ч;
	Возврат Числа.Свернуть(Плюс, 0);
КонецФункции`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /Функция __Сумма_Плюс\(Акк, Ч\)/);
  assert.match(bsl, /__Сумма_Плюс\(_tsl_1, _tsl_2\)/);
});

test("тип возврата стрелочной функции проверяется", () => {
  const src = `Функция Плохо(X: Число): Строка => X * 2;
Процедура P()
	Y = Плохо(1);
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => m.includes("возвращаемое значение")));
});

test("захват в стрелочной функции в теле — через контекст-объект", () => {
  const src = `Процедура P(Ставка: Число)
	Функция С(X: Число): Число => X * Ставка;
	Y = С(2);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /Функция __P_С\(X, __Контекст\)/);
  assert.match(bsl, /__P_С\(2, Новый Структура\("Ставка", Ставка\)\)/);
  assert.match(bsl, /Возврат X \* __Контекст\.Ставка;/);
});

test("стрелочная функция работает как аргумент Отобразить", () => {
  const src = `Функция Кв(X: Число): Число => X * X;
Процедура P(Числа: Массив<Число>)
	Р: Массив<Число> = Числа.Отобразить(Кв);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("голая стрелочная функция без `Функция`: Имя = (p) => expr", () => {
  const src = `Тип Стр = Структура<{ Цена: Число }>;
Процедура P(Заказ: Массив<Стр>)
	Плюс = (Акк: Число, С: Стр): Число => Акк + С.Цена;
	Р: Число = Заказ.Свернуть(Плюс, 0);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /Функция __P_Плюс\(Акк, С\)/);
  assert.match(bsl, /__P_Плюс\(Р, _tsl_1\)/);
});

test("голая стрелочная функция без аннотации типа возврата", () => {
  const src = `Процедура P()
	Кв = (X: Число) => X * X;
	Y: Число = Кв(3);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  assert.match(compile(src).bsl, /Функция __P_Кв\(X\)/);
});

test("обычное присваивание в скобках не ломается", () => {
  const src = `Процедура P()
	А = (1 + 2) * 3;
	Б = (1);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /А = 1 \+ 2 \* 3;/);
});

test("голая стрелочная функция с захватом — контекст-объект", () => {
  const src = `Процедура P(Ставка: Число)
	Плюс = (X: Число) => X + Ставка;
	Р = Плюс(1);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /Функция __P_Плюс\(X, __Контекст\)/);
  assert.match(bsl, /__P_Плюс\(1, Новый Структура\("Ставка", Ставка\)\)/);
});
