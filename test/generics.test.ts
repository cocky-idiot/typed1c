import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { check } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";

function run(src: string, strict = false): DiagnosticBag {
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict }, diagnostics);
  return diagnostics;
}

function errors(src: string, strict = false): string[] {
  return run(src, strict)
    .items.filter((d) => d.severity === "error")
    .map((d) => d.message);
}

test("generic function infers T from argument and return", () => {
  const src = `
Функция Первый<T>(Элементы: Массив<T>): T
  Возврат Элементы.Получить(0);
КонецФункции
Процедура P()
  Числа: Массив<Число> = Новый Массив;
  X: Число = Первый(Числа);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("generic function rejects wrong inferred return type", () => {
  const src = `
Функция Первый<T>(Элементы: Массив<T>): T
  Возврат Элементы.Получить(0);
КонецФункции
Процедура P()
  Числа: Массив<Число> = Новый Массив;
  Y: Строка = Первый(Числа);
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => m.includes("Строка") && m.includes("Число")));
});

test("two type parameters unify from two arguments", () => {
  const src = `
Функция Свернуть<T>(Элементы: Массив<T>, Начальное: T): T
  Возврат Начальное;
КонецФункции
Процедура P()
  Числа: Массив<Число> = Новый Массив;
  Z: Число = Свернуть(Числа, 0);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("generic type alias expands with type arguments", () => {
  const src = `
Тип Пара<A, B> = Структура<{ Первый: A, Второй: B }>;
Процедура P(p: Пара<Число, Строка>)
  X: Число = p.Первый;
  Y: Строка = p.Второй;
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("generic type alias detects field mismatch", () => {
  const src = `
Тип Пара<A, B> = Структура<{ Первый: A, Второй: B }>;
Процедура P(p: Пара<Число, Строка>)
  Y: Число = p.Второй;
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => m.includes("Второй") || m.includes("Строка")));
});

test("unresolved type parameter falls back to Любой (no false positives)", () => {
  const src = `
Функция Идентичность<T>(X: T): T
  Возврат X;
КонецФункции
Процедура P()
  A = Идентичность(1);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});
