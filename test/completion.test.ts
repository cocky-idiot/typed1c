import { test } from "node:test";
import assert from "node:assert/strict";
import { filterByPrefix, memberPrefixAt, membersOf, moduleNames } from "../src/lsp/completion.js";
import { resolveTypeForLsp } from "../src/lsp/infer-types.js";
import { parse } from "../src/parser/parser.js";

test("membersOf: методы Массив", () => {
  const type = resolveTypeForLsp({
    kind: "GenericType",
    name: { kind: "NamedType", parts: ["Массив"], span: { file: "t", start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: 1, offset: 0 } } },
    args: [],
    span: { file: "t", start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: 1, offset: 0 } },
  });
  const names = membersOf(type).map((m) => m.label);
  // Подсказки — в написании 1С (`Отобразить`), не внутренним ключом.
  assert.ok(names.includes("Отобразить"), names.join(","));
  assert.ok(names.includes("Добавить"), names.join(","));
  assert.deepEqual(
    filterByPrefix(membersOf(type), "От").map((m) => m.label),
    ["Отобразить", "Отфильтровать"],
  );
});

test("memberPrefixAt: `Числа.От|` → приёмник и префикс", () => {
  const text = "Числа.От";
  assert.deepEqual(memberPrefixAt(text, text.length), { object: "Числа", prefix: "От" });
  assert.equal(memberPrefixAt("Числа = 1", 9), null);
});

test("moduleNames: функции и параметры модуля", () => {
  const src = `Функция СуммаКвадратов(Числа: Массив<Число>)
	Возврат Числа;
КонецФункции`;
  const { file } = parse("t.tsl", src);
  const names = moduleNames(file, 20).map((n) => n.label);
  assert.ok(names.includes("СуммаКвадратов"), names.join(","));
  assert.ok(names.includes("Числа"), names.join(","));
});
