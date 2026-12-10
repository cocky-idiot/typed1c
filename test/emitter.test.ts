import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { emit } from "../src/codegen/emitter.js";

function compile(src: string): string {
  const r = parse("t.tsl", src);
  const errors = r.diagnostics.items.filter((d) => d.severity === "error");
  assert.deepEqual(errors.map((e) => e.message), [], "no syntax errors expected");
  return emit(r.file).bsl;
}

test("type aliases are erased entirely", () => {
  const bsl = compile("Тип T = Структура<{ A: Число }>;\nПроцедура P()\nКонецПроцедуры");
  assert.equal(bsl, "Процедура P()\nКонецПроцедуры\n");
});

test("param and return annotations are erased", () => {
  const bsl = compile("Функция F(a: Число, b: Строка): Булево Экспорт\n Возврат Истина;\nКонецФункции");
  assert.match(bsl, /^Функция F\(a, b\) Экспорт$/m);
});

test("generic container annotation is erased, constructor preserved", () => {
  const bsl = compile("Процедура P()\n X: Массив<Число> = Новый Массив(10);\nКонецПроцедуры");
  assert.match(bsl, /X = Новый Массив\(10\);/);
});

test("declaration without initializer is not emitted (decision A)", () => {
  const bsl = compile("Процедура P()\n X: Строка;\n Y: Строка | Неопределено;\nКонецПроцедуры");
  assert.equal(bsl, "Процедура P()\nКонецПроцедуры\n");
  assert.doesNotMatch(bsl, /Неопределено/);
});

test("union type is erased from runtime", () => {
  const bsl = compile("Процедура P()\n X: Строка | Неопределено = Неопределено;\nКонецПроцедуры");
  assert.match(bsl, /X = Неопределено;/);
});

test("break/continue/legacy decl emitted as-is", () => {
  const bsl = compile(
    "Процедура P()\n Перем A, B;\n Пока Истина Цикл\n  Прервать;\n  Продолжить;\n КонецЦикла;\nКонецПроцедуры",
  );
  assert.match(bsl, /Перем A, B;/);
  assert.match(bsl, /Прервать;/);
  assert.match(bsl, /Продолжить;/);
});

test("line map maps emitted lines back to source lines", () => {
  const r = parse("t.tsl", "Процедура P()\n X: Число = 1;\n Y: Число = 2;\nКонецПроцедуры");
  const { lineMap } = emit(r.file);
  const pairs = lineMap.map((m) => [m.sourceLine, m.bslLine]);
  assert.deepEqual(pairs, [
    [1, 1],
    [2, 2],
    [3, 3],
  ]);
});

test("indentation is tab-based and nested correctly", () => {
  const bsl = compile("Процедура P()\n Если Истина Тогда\n  X: Число = 1;\n КонецЕсли;\nКонецПроцедуры");
  assert.equal(bsl, "Процедура P()\n\tЕсли Истина Тогда\n\t\tX = 1;\n\tКонецЕсли;\nКонецПроцедуры\n");
});
