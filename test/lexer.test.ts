import { test } from "node:test";
import assert from "node:assert/strict";
import { lex } from "../src/lexer/lexer.js";

test("identifiers are case-insensitive via key, casing preserved", () => {
  const r = lex("t.tsl", "Сумма Итого SUM");
  const idents = r.tokens.filter((t) => t.type === "ident");
  assert.deepEqual(
    idents.map((t) => [t.lexeme, t.key]),
    [
      ["Сумма", "сумма"],
      ["Итого", "итого"],
      ["SUM", "sum"],
    ],
  );
});

test("keywords are recognized regardless of case", () => {
  const r = lex("t.tsl", "функция ФУНКЦИЯ Функция");
  assert.ok(r.tokens.slice(0, 3).every((t) => t.type === "keyword" && t.key === "функция"));
});

test("attached member access is one identifier token split by parser", () => {
  const r = lex("t.tsl", "Заказ.Код");
  assert.equal(r.tokens[0]!.type, "ident");
  assert.equal(r.tokens[0]!.lexeme, "Заказ.Код");
});

test("dates and numbers", () => {
  const r = lex("t.tsl", "123 0.5 '20260101'");
  assert.equal(r.tokens[0]!.value, 123);
  assert.equal(r.tokens[1]!.value, 0.5);
  assert.equal(r.tokens[2]!.type, "date");
});

test("digits followed by member access keep the dot as punctuation", () => {
  const r = lex("t.tsl", "A(1).B()");
  assert.deepEqual(
    r.tokens.slice(0, -1).map((t) => `${t.type}:${t.lexeme}`),
    ["ident:A", "punct:(", "number:1", "punct:)", "punct:.", "ident:B", "punct:(", "punct:)"],
  );
  assert.deepEqual(r.diagnostics.items, []);
});

test("multi-line string with | continuation is one token", () => {
  const src = 'Стр = "первая\n| вторая";';
  const r = lex("t.tsl", src);
  const str = r.tokens.find((t) => t.type === "string")!;
  // 1C: `|` — синтаксис. Отступ перед `|` в строке — форматирование кода
  // (при `\t|` в реальных модулях), после `|` — содержимое.
  assert.equal(str.value, "первая\n вторая");
});

test("span coordinates are 1-based", () => {
  const r = lex("t.tsl", "А\n  Б");
  const b = r.tokens[1]!;
  assert.equal(b.span.start.line, 2);
  assert.equal(b.span.start.column, 3);
});
