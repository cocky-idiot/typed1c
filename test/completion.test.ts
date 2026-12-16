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

test("moduleNames: локальные переменные и переменные циклов (для Ctrl+Space без точки)", () => {
  const src = `Процедура П(Выборка)
	МассивРезультатов = Новый Массив();
	Для Каждого Эл Из Выборка Цикл
		К = Эл;
	КонецЦикла;
	Для Индекс = 1 По 3 Цикл
	КонецЦикла;
	Х: Число = 1;
	МассивРез
КонецПроцедуры`;
  const { file } = parse("t.tsl", src);
  const at = src.indexOf("\tМассивРез\n");
  const names = moduleNames(file, at).map((n) => n.label);
  for (const n of ["МассивРезультатов", "Выборка", "Эл", "К", "Индекс", "Х"]) {
    assert.ok(names.includes(n), n + " в " + names.join(","));
  }
});

test("Ctrl+Space по недописанному имени: локальные переменные в подсказках без точки", () => {
  const src = "Процедура П(Выборка)\n\tМассивРезультатов = Новый Массив();\n\tМассивРез\nКонецПроцедуры";
  const { file } = parse("t.tsl", src);
  const at = src.indexOf("\tМассивРез\n") + "\tМассивРез".length;
  const names = moduleNames(file, at).map((n) => n.label);
  assert.ok(names.includes("МассивРезультатов"), names.join(","));
  assert.deepEqual(filterByPrefix(moduleNames(file, at), "МассивРез").map((n) => n.label), ["МассивРезультатов"]);
});

test("memberPrefixAt: пробел после точки (`МассивРезультатов. ` / `. Д`) — тоже члены", () => {
  assert.deepEqual(memberPrefixAt("МассивРезультатов. ", "МассивРезультатов. ".length), { object: "МассивРезультатов", prefix: "" });
  assert.deepEqual(memberPrefixAt("МассивРезультатов. Д", "МассивРезультатов. Д".length), { object: "МассивРезультатов", prefix: "Д" });
});
