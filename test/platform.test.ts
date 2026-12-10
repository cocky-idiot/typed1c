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

function errors(src: string): string[] {
  return run(src)
    .items.filter((d) => d.severity === "error")
    .map((d) => d.message);
}

test("string builtin methods are typed", () => {
  const src = `
Процедура P(s: Строка)
  N: Число = СтрДлина(s);
  U: Строка = СтрВРег(s);
  Len: Число = s.Длина;
  Up: Строка = s.ВРег;
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("wrong argument to string builtin is reported", () => {
  const src = `
Процедура P()
  N: Число = СтрДлина(42);
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => m.includes("Строка") && m.includes("Число")));
});

test("date functions and methods are typed", () => {
  const src = `
Процедура P()
  Y: Число = Год(Дата());
  M: Число = Дата().Месяц;
  N: Число = Дата().Добавить("День", 1).Год();
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("string split returns Массив<Строка>", () => {
  const src = `
Процедура P(s: Строка)
  Parts: Массив<Строка> = СтрРазделить(s, ",");
  Parts.Добавить("x");
  Parts.Добавить(1);
КонецПроцедуры`;
  const e = errors(src);
  assert.ok(e.some((m) => m.includes("Строка") && m.includes("Число")));
});

test("number methods infer correct return type", () => {
  const src = `
Процедура P(n: Число)
  I: Число = n.Целое;
  L: Число = n.Количество;
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("неизвестный метод у известного типа — ошибка", () => {
  const src = `
Процедура P(s: Строка)
  X = s.НесуществующийМетод();
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => m.includes("не содержит метода")));
});
