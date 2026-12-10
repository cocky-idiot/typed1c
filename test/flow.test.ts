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

function warnings(src: string): string[] {
  return run(src)
    .items.filter((d) => d.severity === "warning")
    .map((d) => d.message);
}

test("narrowing survives early exit: after guard the variable is Строка", () => {
  const src = `
Функция F(x: Строка | Неопределено): Число
  Если x = Неопределено Тогда
    Возврат 0;
  КонецЕсли;
  // Here x is narrowed to Строка on the fall-through path.
  Возврат СтрДлина(x);
КонецФункции`;
  // СтрДлина is unknown -> Any, but the call arg must not be an error.
  assert.deepEqual(errors(src), []);
});

test("narrowing across if: both branches narrow before merging", () => {
  const src = `
Функция F(x: Строка | Неопределено): Число
  Если x <> Неопределено Тогда
    Возврат 1;
  Иначе
    Возврат 0;
  КонецЕсли;
КонецФункции`;
  assert.deepEqual(errors(src), []);
});

test("branch that exits still allows narrowed flow after the if", () => {
  const src = `
Функция F(x: Число | Неопределено): Число
  Если x = Неопределено Тогда
    Возврат 0;
  КонецЕсли;
  Возврат x + 1;
КонецФункции`;
  assert.deepEqual(errors(src), []);
});

test("variable assigned in only one branch is not definitely assigned", () => {
  const src = `
Процедура P(flag: Булево)
  X: Число;
  Если flag Тогда
    X = 1;
  КонецЕсли;
  Сообщить(X);
КонецПроцедуры`;
  assert.ok(warnings(src).some((m) => m.includes("до присваивания")));
  assert.ok(errors(src, true).some((m) => m.includes("до присваивания")));
});

test("variable assigned in both branches is definitely assigned", () => {
  const src = `
Процедура P(flag: Булево)
  X: Число;
  Если flag Тогда
    X = 1;
  Иначе
    X = 2;
  КонецЕсли;
  Y: Число = X + 1;
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  assert.deepEqual(warnings(src).filter((m) => m.includes("X")), []);
});

test("unreachable code after Возврат is reported", () => {
  const src = `
Функция F(): Число
  Возврат 1;
  Сообщить("никогда");
КонецФункции`;
  assert.ok(warnings(src).some((m) => m.includes("Недостижимый код")));
});

test("composition: И and Не in conditions narrow both sides", () => {
  const src = `
Функция F(a: Строка | Неопределено, b: Число | Неопределено): Число
  Если a <> Неопределено И b <> Неопределено Тогда
    Возврат b + 1;
  КонецЕсли;
  Возврат 0;
КонецФункции`;
  assert.deepEqual(errors(src), []);
});

test("while loop keeps assigned flags conservative", () => {
  const src = `
Процедура P()
  X: Число;
  Пока Истина Цикл
    X = 1;
  КонецЦикла;
  Сообщить(X);
КонецПроцедуры`;
  // Body may not execute, so X is not definitely assigned.
  assert.ok(warnings(src).some((m) => m.includes("до присваивания")));
});

test("narrowing through ИначеЕсли chain", () => {
  const src = `
Функция F(x: Число | Строка | Неопределено): Число
  Если x = Неопределено Тогда
    Возврат 0;
  ИначеЕсли ТипЗнч(x) = Тип("Строка") Тогда
    Возврат 1;
  Иначе
    Возврат x + 1;
  КонецЕсли;
КонецФункции`;
  assert.deepEqual(errors(src), []);
});

test("for-loop body assignments are not definite after the loop", () => {
  const src = `
Процедура P()
  X: Число;
  Для i = 1 По 10 Цикл
    X = i;
  КонецЦикла;
  Сообщить(X);
КонецПроцедуры`;
  assert.ok(warnings(src).some((m) => m.includes("до присваивания")));
});
