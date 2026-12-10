import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkProject, collectModules } from "../src/checker/project.js";

function makeProject(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "tsl-proj-"));
  for (const [rel, text] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, text, "utf8");
  }
  return root;
}

test("collects .tsl modules recursively", () => {
  const root = makeProject({ "a.tsl": "", "sub/b.tsl": "", "sub/c.txt": "" });
  assert.equal(collectModules(root).length, 2);
});

test("reports wrong arity of an exported routine", () => {
  const root = makeProject({
    "lib/s.tsl": "Функция F(A, B = 1) Экспорт\n Возврат A;\nКонецФункции",
    "app/m.tsl": "Процедура P()\n X = F(1, 2, 3);\nКонецПроцедуры",
  });
  const r = checkProject({ root, strict: false, allowAllModules: true });
  assert.ok(r.diagnostics.some((d) => d.code === "E4002"));
});

test("accepts optional arguments within arity range", () => {
  const root = makeProject({
    "lib/s.tsl": "Функция F(A, B = 1) Экспорт\n Возврат A;\nКонецФункции",
    "app/m.tsl": "Процедура P()\n X = F(1);\n Y = F(1, 2);\nКонецПроцедуры",
  });
  const r = checkProject({ root, strict: false, allowAllModules: true });
  assert.deepEqual(
    r.diagnostics.filter((d) => d.code === "E4002"),
    [],
  );
});

test("local routines shadow exports and are not reported", () => {
  const root = makeProject({
    "lib/s.tsl": "Функция F(A) Экспорт\n Возврат A;\nКонецФункции",
    "app/m.tsl": "Функция F(A, B)\n Возврат A;\nКонецФункции\nПроцедура P()\n X = F(1, 2);\nКонецПроцедуры",
  });
  const r = checkProject({ root, strict: false, allowAllModules: true });
  assert.deepEqual(
    r.diagnostics.filter((d) => d.code === "E4002"),
    [],
  );
});

test("without allowAllModules, cross-directory exports are not resolved", () => {
  const root = makeProject({
    "lib/s.tsl": "Функция F(A) Экспорт\n Возврат A;\nКонецФункции",
    "app/m.tsl": "Процедура P()\n X = F(1, 2, 3);\nКонецПроцедуры",
  });
  const suppressed = checkProject({ root, strict: false });
  assert.deepEqual(suppressed.diagnostics.filter((d) => d.code === "E4002"), []);
  const enabled = checkProject({ root, strict: false, allowAllModules: true });
  assert.ok(enabled.diagnostics.some((d) => d.code === "E4002"));
});

test("reports ambiguous exports from different modules", () => {
  const root = makeProject({
    "lib/a.tsl": "Функция F(A) Экспорт\n Возврат A;\nКонецФункции",
    "lib/b.tsl": "Функция F(A) Экспорт\n Возврат A;\nКонецФункции",
    "app/m.tsl": "Процедура P()\n X = F(1);\nКонецПроцедуры",
  });
  const r = checkProject({ root, strict: false, allowAllModules: true });
  assert.ok(r.diagnostics.some((d) => d.code === "W4001"));
});

test("local type errors are reported per module with coordinates", () => {
  const root = makeProject({
    "a.tsl": "Процедура P()\n X: Число = \"строка\";\nКонецПроцедуры",
  });
  const r = checkProject({ root, strict: false });
  const err = r.diagnostics.find((d) => d.severity === "error");
  assert.ok(err);
  assert.equal(err!.line, 2);
});
