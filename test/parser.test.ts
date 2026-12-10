import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";

function parseClean(src: string) {
  const r = parse("t.tsl", src);
  const errors = r.diagnostics.items.filter((d) => d.severity === "error");
  assert.deepEqual(errors.map((e) => e.message), [], "no syntax errors expected");
  return r.file;
}

test("function with typed params and return", () => {
  const f = parseClean(
    "Функция F(a: Число, b: Строка): Булево\n Возврат Истина;\nКонецФункции",
  );
  const fn = f.items[0]!;
  assert.equal(fn.kind, "FunctionDecl");
  if (fn.kind !== "FunctionDecl") return;
  assert.equal(fn.params[0]!.type?.kind, "NamedType");
  assert.equal(fn.returnType?.kind, "NamedType");
});

test("assignment vs comparison", () => {
  const f = parseClean("Процедура P()\n А = 1;\n Если Б = 2 Тогда\n  В = 3;\n КонецЕсли;\nКонецПроцедуры");
  const proc = f.items[0]!;
  if (proc.kind !== "ProcedureDecl") throw new Error("expected procedure");
  assert.equal(proc.body[0]!.kind, "AssignStatement");
  const ifStmt = proc.body[1]!;
  assert.equal(ifStmt.kind, "IfStatement");
  if (ifStmt.kind !== "IfStatement") return;
  assert.equal(ifStmt.branches[0]!.condition.kind, "BinaryExpression");
});

test("typed var decl with and without initializer", () => {
  const f = parseClean("Процедура P()\n X: Число;\n Y: Число = 5;\nКонецПроцедуры");
  const proc = f.items[0]! as any;
  assert.equal(proc.body[0].kind, "VarDeclStatement");
  assert.equal(proc.body[0].init, null);
  assert.notEqual(proc.body[1].init, null);
});

test("for vs for-each disambiguation", () => {
  const f = parseClean(
    "Процедура P()\n Для i = 1 По 10 Цикл\n КонецЦикла;\n Для Каждого x Из Список Цикл\n КонецЦикла;\nКонецПроцедуры",
  );
  const proc = f.items[0]! as any;
  assert.equal(proc.body[0].kind, "ForStatement");
  assert.equal(proc.body[1].kind, "ForEachStatement");
});

test("break / continue / legacy Перем parse", () => {
  const f = parseClean(
    "Процедура P()\n Перем A, B;\n Пока Истина Цикл\n  Прервать;\n  Продолжить;\n КонецЦикла;\nКонецПроцедуры",
  );
  const proc = f.items[0]! as any;
  assert.equal(proc.body[0].kind, "LegacyVarDecl");
  const loop = proc.body[1];
  assert.equal(loop.kind, "WhileStatement");
  assert.equal(loop.body[0].kind, "BreakStatement");
  assert.equal(loop.body[1].kind, "ContinueStatement");
});

test("struct type with optional field", () => {
  const f = parseClean("Тип T = Структура<{ Код: Строка, Скидка?: Число }>;");
  const alias = f.items[0]!;
  assert.equal(alias.kind, "TypeAliasDecl");
  if (alias.kind !== "TypeAliasDecl") return;
  const st = alias.type;
  assert.equal(st.kind, "StructType");
  if (st.kind !== "StructType") return;
  assert.equal(st.fields.length, 2);
  assert.equal(st.fields[1]!.optional, true);
});

test("generic and union precedence", () => {
  const f = parseClean("Тип T = Массив<Строка> | Неопределено;");
  const alias = f.items[0]! as any;
  assert.equal(alias.type.kind, "UnionType");
  assert.equal(alias.type.members[0].kind, "GenericType");
});

test("syntax error is reported with coordinates", () => {
  const r = parse("t.tsl", "Процедура P(\nКонецПроцедуры");
  const errs = r.diagnostics.items.filter((d) => d.severity === "error");
  assert.ok(errs.length > 0);
  // First error is the missing parameter name / closing paren, near line 1-2.
  assert.ok(errs[0]!.span.start.line >= 1);
  assert.ok(errs[0]!.span.file === "t.tsl");
});
