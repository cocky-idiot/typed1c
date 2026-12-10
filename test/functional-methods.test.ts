import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { check } from "../src/checker/checker.js";
import { emit } from "../src/codegen/emitter.js";
import { DiagnosticBag } from "../src/diagnostics.js";

const FUNCS = `Функция Квадрат(Ч: Число): Число
	Возврат Ч * Ч;
КонецФункции
Функция Чётное(Ч: Число): Булево
	Возврат Ч % 2 = 0;
КонецФункции
Функция Сложить(Акк: Число, Ч: Число): Число
	Возврат Акк + Ч;
КонецФункции
`;

function compile(src: string) {
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false }, diagnostics);
  return { diagnostics, bsl: diagnostics.hasErrors ? "" : emit(file).bsl };
}

function errors(src: string): string[] {
  return compile(src).diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message);
}

test("Отобразить: типы и развёртка в цикл", () => {
  const src = `${FUNCS}Процедура P(Числа: Массив<Число>)
	Кв: Массив<Число> = Числа.Отобразить(Квадрат);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /Кв = Новый Массив;/);
  assert.match(bsl, /Для Каждого _tsl_1 Из Числа Цикл/);
  assert.match(bsl, /Кв\.Добавить\(Квадрат\(_tsl_1\)\);/);
  assert.doesNotMatch(bsl, /Выполнить|Вычислить/);
});

test("Отфильтровать: типы и развёртка в цикл с Если", () => {
  const src = `${FUNCS}Процедура P(Числа: Массив<Число>)
	Ч: Массив<Число> = Числа.Отфильтровать(Чётное);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /Если Чётное\(_tsl_1\) Тогда/);
  assert.match(bsl, /Ч\.Добавить\(_tsl_1\);/);
});

test("Свернуть: типы и развёртка с накоплением", () => {
  const src = `${FUNCS}Процедура P(Числа: Массив<Число>)
	Сумма: Число = Числа.Свернуть(Сложить, 0);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /Сумма = 0;/);
  assert.match(bsl, /Сумма = Сложить\(Сумма, _tsl_1\);/);
});

test("Отобразить с несовместимым типом результата ловится", () => {
  const src = `${FUNCS}Процедура P(Числа: Массив<Число>)
	Плохо: Массив<Строка> = Числа.Отобразить(Квадрат);
КонецПроцедуры`;
  const e = errors(src);
  assert.equal(e.length, 1);
  assert.match(e[0]!, /Строка/);
});

test("Отфильтровать с предикатом не-Булево ловится", () => {
  const src = `Функция Плохой(Ч: Число): Число
	Возврат Ч;
КонецФункции
Процедура P(Числа: Массив<Число>)
	Ч: Массив<Число> = Числа.Отфильтровать(Плохой);
КонецПроцедуры`;
  assert.ok(errors(src).length > 0);
});

test("Отобразить со значением вместо функции ловится", () => {
  const src = `Процедура P(Числа: Массив<Число>)
	Кв = Числа.Отобразить(42);
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => m.includes("ожидает функцию")));
});

test("цепочка Отобразить.Отфильтровать разворачивается во вложенные циклы", () => {
  const src = `${FUNCS}Процедура P(Числа: Массив<Число>)
	Р = Числа.Отобразить(Квадрат);
	Ч: Массив<Число> = Р.Отфильтровать(Чётное);
КонецПроцедуры`;
  const bsl = compile(src).bsl;
  assert.match(bsl, /_tsl_1/);
  assert.match(bsl, /_tsl_2/);
});

test("уникальные имена цикловых переменных в разных развёртках", () => {
  const src = `${FUNCS}Процедура P(Числа: Массив<Число>)
	А = Числа.Отобразить(Квадрат);
	Б = Числа.Свернуть(Сложить, 0);
КонецПроцедуры`;
  const bsl = compile(src).bsl;
  assert.match(bsl, /_tsl_1/);
  assert.match(bsl, /_tsl_2/);
});

test("возврат функционального метода разворачивается через временную переменную", () => {
  const src = `${FUNCS}Функция Сумма(Числа: Массив<Число>): Число
	Возврат Числа.Свернуть(Сложить, 0);
КонецФункции`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /_tsl_1 = 0;/);
  assert.match(bsl, /Для Каждого _tsl_2 Из Числа Цикл/);
  assert.match(bsl, /_tsl_1 = Сложить\(_tsl_1, _tsl_2\);/);
  assert.match(bsl, /Возврат _tsl_1;/);
});
