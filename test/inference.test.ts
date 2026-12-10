import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { check } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";

function run(src: string): DiagnosticBag {
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false }, diagnostics);
  return diagnostics;
}

function errors(src: string): string[] {
  return run(src)
    .items.filter((d) => d.severity === "error")
    .map((d) => d.message);
}

test("return type is inferred through a binary expression", () => {
  const src = `
Функция Сумма(А: Число, Б: Число)
  Возврат А + Б;
КонецФункции
Процедура P()
  X: Число = Сумма(1, 2);
  Y: Строка = Сумма(1, 2);
КонецПроцедуры`;
  const e = errors(src);
  assert.equal(e.length, 1);
  assert.match(e[0]!, /"Y".*Число/);
});

test("return type is inferred through a platform call", () => {
  const src = `
Функция Верхний(Текст: Строка)
  Возврат СтрВРег(Текст);
КонецФункции
Процедура P()
  S: Строка = Верхний("a");
  B: Булево = Верхний("a");
КонецПроцедуры`;
  const e = errors(src);
  assert.equal(e.length, 1);
  assert.match(e[0]!, /"B".*Строка/);
});

test("return type is inferred through an argument's method chain", () => {
  const src = `
Функция Количество(Т: ТаблицаЗначений)
  Возврат Т.Количество();
КонецФункции
Процедура P()
  N: Число = Количество(Новый ТаблицаЗначений);
  S: Строка = Количество(Новый ТаблицаЗначений);
КонецПроцедуры`;
  const e = errors(src);
  assert.equal(e.length, 1);
  assert.match(e[0]!, /"S".*Число/);
});

test("return type joins branches", () => {
  const src = `
Функция А(Флаг: Булево)
  Если Флаг Тогда
    Возврат 1;
  Иначе
    Возврат "text";
  КонецЕсли;
КонецФункции
Процедура P()
  OK: Число | Строка = А(Истина);
  BAD: Число = А(Истина);
КонецПроцедуры`;
  const e = errors(src);
  assert.equal(e.length, 1);
  assert.match(e[0]!, /"BAD"/);
});

test("inferred return flows through another bare function (transitively)", () => {
  const src = `
Функция Внут()
  Возврат 1;
КонецФункции
Функция Внеш()
  Возврат Внут();
КонецФункции
Процедура P()
  X: Число = Внеш();
  Y: Строка = Внеш();
КонецПроцедуры`;
  const e = errors(src);
  assert.equal(e.length, 1);
  assert.match(e[0]!, /"Y".*Число/);
});

test("mutual recursion terminates and uses a Неопределено hypothesis", () => {
  const src = `
Функция A()
  Возврат B();
КонецФункции
Функция B()
  Возврат A();
КонецФункции
Процедура P()
  X: Число = A();
КонецПроцедуры`;
  // A пишет `Возврат B()`, и пока B считается, A — гипотеза `Неопределено`.
  // Важно, что проверка завершается и не маскирует типы «Любым».
  const e = errors(src);
  assert.ok(e.some((m) => m.includes("Неопределено")), e.join(" | "));
});

test("explicit generic return substitutes the inferred argument", () => {
  const src = `
Функция Ид<T>(X: T): T
  Возврат X;
КонецФункции
Процедура P()
  A: Число = Ид(1);
  B: Строка = Ид(1);
КонецПроцедуры`;
  const e = errors(src);
  assert.equal(e.length, 1);
  assert.match(e[0]!, /"B".*Число/);
});

test("bare generic return surfaces as the type variable (documented limitation)", () => {
  // The legacy rule requires type variables to be declared in the signature.
  // Without `: T` the return is inferred with `T` unresolved.
  const src = `
Функция Ид<T>(X: T)
  Возврат X;
КонецФункции
Процедура P()
  A = Ид(1);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("function without Возврат infers Неопределено, not ЛЮБОЙ", () => {
  const src = `
Функция СуммаЗаказа(Заказ: Массив<Число>)
  Результат = 0;
  Для Каждого Строка Из Заказ Цикл
    Результат = Результат + Строка;
  КонецЦикла;
КонецФункции
Процедура P()
  Сумма = СуммаЗаказа(Новый Массив);
  Сумма = Сумма + 1;
КонецПроцедуры`;
  const e = errors(src);
  assert.ok(e.some((m) => m.includes("оператор '+'") && m.includes("Неопределено")), e.join("\n"));
});

test("non-exhaustive function returns T | Неопределено", () => {
  const src = `
Функция Частичная(X: Булево)
  Если X Тогда
    Возврат 1;
  КонецЕсли;
КонецФункции
Процедура P()
  B: Число = Частичная(Истина);
КонецПроцедуры`;
  const e = errors(src);
  assert.equal(e.length, 1);
  assert.match(e[0]!, /Число \| Неопределено/);
});

test("exhaustive function keeps its exact return type", () => {
  const src = `
Функция Полная(X: Булево)
  Если X Тогда
    Возврат 1;
  Иначе
    Возврат 2;
  КонецЕсли;
КонецФункции
Процедура P()
  A: Число = Полная(Истина);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("тип возврата выводится, когда локальная переменная объявлена внутри цикла", () => {
  const src = `Тип СтрокаЗаказа = Структура<{ Количество: Число, Цена: Число, Скидка?: Число }>;
Тип Заказ = Массив<СтрокаЗаказа>;

Функция СуммаЗаказа(Заказ: Заказ)
	Итог = 0;
	Для Каждого СтрокаЗаказа Из Заказ Цикл
		Итог = Итог + СтрокаЗаказа.Количество * СтрокаЗаказа.Цена - (СтрокаЗаказа.Скидка ?? 0);
	КонецЦикла;
	Возврат Итог;
КонецФункции

Процедура P(Заказ: Заказ)
	Плохо: Строка = СуммаЗаказа(Заказ);
КонецПроцедуры`;
  const e = errors(src);
  assert.equal(e.length, 1, e.join(" | "));
  assert.match(e[0]!, /Строка/);
  assert.match(e[0]!, /Число/);
});
