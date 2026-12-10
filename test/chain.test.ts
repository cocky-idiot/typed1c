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

test("цепочка map().reduce() разворачивается в два цикла", () => {
  const src = `СуммаКвадратов = (xs: Массив<Число>) => xs.map((x) => x * x).reduce((acc, cur) => acc + cur, 0);`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;

  // Мусора от необработанной лямбды быть не должно.
  assert.doesNotMatch(bsl, /не поддерживается как значение/);

  // Два цикла: длинные имена (map развёрнут раньше reduce).
  const first = /Для Каждого (\w+) Из xs Цикл/.exec(bsl);
  assert.ok(first, bsl);
  assert.match(bsl, /\.Добавить\(\w+ \* \w+\);/);
  assert.match(bsl, /Для Каждого \w+ Из _tsl_\d+ Цикл/);
  assert.match(bsl, /_tsl_\d+ = 0;/);
});

test("трёхступенчатая цепочка map().filter().reduce()", () => {
  const src = `Процедура P(Числа: Массив<Число>)
	Р: Число = Числа.map((x) => x * 2).filter((x) => x > 3).reduce((a, c) => a + c, 0);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.doesNotMatch(bsl, /не поддерживается как значение/);
  // Три цикла.
  assert.equal((bsl.match(/Для Каждого/g) ?? []).length, 3);
  assert.match(bsl, /Р = 0;/);
  assert.match(bsl, /Р = Р \+/);
});

test("цепочка с двойным map()", () => {
  const src = `Процедура P(Числа: Массив<Число>)
	Кв: Массив<Число> = Числа.map((x) => x * x).map((y) => y + 1);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.doesNotMatch(bsl, /не поддерживается как значение/);
  assert.equal((bsl.match(/Для Каждого/g) ?? []).length, 2);
});
