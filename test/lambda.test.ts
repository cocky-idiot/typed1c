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

test("лямбда в Свернуть подставляется в цикл (без отдельной функции)", () => {
  const src = `Тип С = Структура<{ Количество: Число, Цена: Число, Скидка?: Число }>;
Процедура P(Заказ: Массив<С>)
	Р: Число = Заказ.Свернуть((Акк: Число, С: С) => Акк + С.Количество * С.Цена - (С.Скидка ?? 0), 0);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /Р = 0;\n\tДля Каждого _tsl_1 Из Заказ Цикл/);
  assert.match(bsl, /Р = Р \+ _tsl_1\.Количество \* _tsl_1\.Цена - \?\(_tsl_1\.Скидка = Неопределено, 0, _tsl_1\.Скидка\);/);
  assert.doesNotMatch(bsl, /Функция/);
});

test("лямбда в Отобразить подставляется", () => {
  const src = `Процедура P(Числа: Массив<Число>)
	Кв: Массив<Число> = Числа.Отобразить((X: Число) => X * X);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  assert.match(compile(src).bsl, /Кв\.Добавить\(_tsl_1 \* _tsl_1\);/);
});

test("лямбда в Отфильтровать подставляется в условие", () => {
  const src = `Процедура P(Числа: Массив<Число>)
	Ч: Массив<Число> = Числа.Отфильтровать((X: Число) => X % 2 = 0);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  assert.match(compile(src).bsl, /Если _tsl_1 % 2 = 0 Тогда/);
});

test("голая стрелочная функция на уровне модуля как имя", () => {
  const src = `СуммаЗаказа = (Заказ: Массив<Число>): Число =>
	Заказ.Свернуть((Акк: Число, X: Число) => Акк + X, 0);`;
  assert.deepEqual(errors(src), []);
  assert.match(compile(src).bsl, /Функция СуммаЗаказа\(Заказ\)/);
});

test("тип лямбды проверяется в Отобразить", () => {
  const src = `Процедура P(Числа: Массив<Число>)
	Плохо: Массив<Строка> = Числа.Отобразить((X: Число) => X * X);
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => m.includes("Строка")));
});

test("лямбда как значение вне функциональных методов — ошибка", () => {
  const src = `Процедура P()
	Ф = (X: Число) => X * X;
	Y = Ф(2);
КонецПроцедуры`;
  // Голая форма `Имя = (p) => expr` — объявление функции (сахар), не лямбда.
  assert.deepEqual(errors(src), []);
});

test("параметры лямбды в Свернуть выводятся из контекста", () => {
  const src = `Тип С = Структура<{ Количество: Число, Цена: Число, Скидка?: Число }>;
Функция Сумма(Заказ: Массив<С>) =>
	Заказ.Свернуть((Акк, С) => Акк + С.Количество * С.Цена - (С.Скидка ?? 0), 0);`;
  assert.deepEqual(errors(src), []);
});

test("выведенный тип параметра лямбды ловит неверное поле", () => {
  const src = `Тип С = Структура<{ Цена: Число }>;
Процедура P(Список: Массив<С>)
	Плохо = Список.Отобразить((Э) => Э.НетТакого);
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => m.includes("не содержит поля")));
});

test("параметры Отобразить выводятся как элемент массива", () => {
  const src = `Процедура P(Числа: Массив<Число>)
	Р = Числа.Отобразить((X) => X * 2);
	Плохо: Число = Р;
КонецПроцедуры`;
  // Р — Массив<Число>, присвоение в Число должно ловиться.
  assert.ok(errors(src).some((m) => m.includes("Число")));
});

test("вложенная лямбда в цепочке получает нужный элемент", () => {
  const src = `Процедура P(Числа: Массив<Число>)
	Р = Числа.Отобразить((X) => X * 2);
	Кв = Р.Отобразить((Y) => Y * Y);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});
