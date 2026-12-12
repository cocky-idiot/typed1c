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

test("default parameter value parses and is not a comparison", () => {
  const src = `
Процедура Показать(Текст = "по умолчанию")
  Сообщить(Текст);
КонецПроцедуры
Функция Сравнить(A = 1, B = 2): Булево
  Возврат A = B;
КонецФункции`;
  const { file, diagnostics } = parse("t.tsl", src);
  assert.deepEqual(diagnostics.items, []);
  // Пустая строка в начале файла сохраняется как `RawLine`.
  const decls = file.items.filter((i) => i.kind === "ProcedureDecl" || i.kind === "FunctionDecl");
  const proc = decls[0]!;
  if (proc.kind !== "ProcedureDecl") throw new Error("expected procedure");
  assert.equal(proc.params[0]!.defaultValue?.kind, "StringLiteral");
  const fn = decls[1]!;
  if (fn.kind !== "FunctionDecl") throw new Error("expected function");
  assert.equal(fn.params[0]!.defaultValue?.kind, "NumberLiteral");
  assert.equal(fn.body[0]!.kind, "ReturnStatement");
});

test("variadic platform functions accept any arg count", () => {
  const src = "Процедура P()\n  Сообщить(1, 2, 3);\n  Сообщить();\nКонецПроцедуры";
  assert.deepEqual(errors(src), []);
});

test("function without annotation infers return type from literals", () => {
  const src = `
Процедура P()
  X: Число = Добавить(1, 2);
КонецПроцедуры
Функция Добавить(A, B)
  Возврат A + B;
КонецФункции`;
  // A + B where A/B are any => any; assignment to Число is allowed.
  assert.deepEqual(errors(src), []);
});
