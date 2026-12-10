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

test("массив: ковариантен по элементам (узкий → широкий)", () => {
  const src = `Процедура P(А: Массив<Строка | Число>)
КонецПроцедуры
Процедура Q(К: Массив<Строка>)
	P(К);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("массив: обратное направление — ошибка", () => {
  const src = `Процедура P(К: Массив<Строка>)
КонецПроцедуры
Процедура Q(А: Массив<Строка | Число>)
	P(А);
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => m.includes("Массив<Строка>")));
});

test("тип функции в аннотации парсится и проверяется", () => {
  const src = `Процедура P(Ф: (X: Число) => Число)
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("параметры функций контравариантны: узкая функция не годится вместо широкой", () => {
  const src = `Процедура Принять(Ф: (X: Строка | Число) => Число)
КонецПроцедуры
Процедура Тест(Ф: (X: Число) => Число)
	Принять(Ф);
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => m.includes("Строка | Число") && m.includes("(Число)")));
});

test("параметры функций: широкая годится вместо узкой", () => {
  const src = `Функция Широкая(X: Строка | Число): Число
	Возврат 1;
КонецФункции
Процедура Нужен(Ф: (X: Число) => Число)
КонецПроцедуры
Процедура Тест()
	Нужен(Широкая);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("результат функции ковариантен, обратное — ошибка", () => {
  const okSrc = `Функция ТолькоЧисло(X: Число): Число
	Возврат X;
КонецФункции
Процедура Нужен(Ф: (X: Число) => Число | Строка)
КонецПроцедуры
Процедура Тест()
	Нужен(ТолькоЧисло);
КонецПроцедуры`;
  assert.deepEqual(errors(okSrc), []);

  const badSrc = `Функция Широкий(X: Число): Число | Строка
	Возврат X;
КонецФункции
Процедура Нужен(Ф: (X: Число) => Число)
КонецПроцедуры
Процедура Тест()
	Нужен(Широкий);
КонецПроцедуры`;
  assert.ok(errors(badSrc).length > 0);
});

test("процедура как значение — ошибка E3082, но её прямой вызов проверяет аргументы", () => {
  const src = `Процедура P2(К: Число)
КонецПроцедуры
Процедура Q2()
	P2("строка");
КонецПроцедуры`;
  const e = errors(src);
  assert.ok(e.some((m) => m.includes("аргумент 1")), e.join(" | "));

  const asValue = `Процедура P2(К: Число)
КонецПроцедуры
Процедура Q2()
	Ф = P2;
КонецПроцедуры`;
  assert.ok(errors(asValue).some((m) => m.includes("процедура, а не функция")));
});
