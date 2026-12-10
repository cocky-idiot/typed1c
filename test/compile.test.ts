import { test } from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/compile.js";

test("compile erases types and returns line map", () => {
  const r = compile("Процедура P()\n  X: Число = 1;\nКонецПроцедуры");
  assert.equal(r.hasErrors, false);
  assert.match(r.bsl, /X = 1;/);
  assert.ok(r.lineMap.length > 0);
  assert.deepEqual(r.diagnostics, []);
});

test("compile reports type errors and emits nothing", () => {
  const r = compile('Процедура P()\n  X: Число = "s";\nКонецПроцедуры');
  assert.equal(r.hasErrors, true);
  assert.equal(r.bsl, "");
  assert.ok(r.diagnostics.some((d) => d.code === "E3000"));
});

test("compile stops after syntax errors (no type phase)", () => {
  const r = compile("Процедура P(\nКонецПроцедуры");
  assert.equal(r.hasErrors, true);
  assert.ok(r.diagnostics.every((d) => d.code.startsWith("E1") || d.code.startsWith("E2")));
});

test("strict mode flags implicit any", () => {
  const src = "Процедура P()\n  X: Число;\n  Сообщить(X);\nКонецПроцедуры";
  assert.equal(compile(src, { strict: false }).hasErrors, false);
  const strict = compile(src, { strict: true });
  assert.equal(strict.hasErrors, true);
  assert.ok(strict.diagnostics.some((d) => d.message.includes("до присваивания")));
});

test("file name is used in diagnostic spans", () => {
  const r = compile('X = "a";', { file: "sample.tsl" });
  assert.ok(r.diagnostics.every((d) => d.span.file === "sample.tsl"));
});
