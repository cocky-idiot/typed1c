import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { Checker } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";
import { PLATFORM_METHODS } from "../src/checker/platform-methods-data.js";

function run(src: string, strict = false) {
  const { file, diagnostics: pd } = parse("t.tsl", src);
  assert.ok(!pd.hasErrors, "parse: " + JSON.stringify(pd.items.map((d) => d.message)));
  const diagnostics = new DiagnosticBag();
  new Checker(diagnostics, { strict, compat: !strict, returnCheck: "off" }).checkModule(file);
  return diagnostics.items;
}
const codes = (src: string, strict = false) => run(src, strict).map((d) => d.code);

test("param types in generated data: Структура.Вставить(Ключ: Строка, Значение: Произвольный?)", () => {
  const m = PLATFORM_METHODS["Структура"]!.methods["Вставить"]!;
  assert.equal(m.params[0]!.type, "Строка");
  assert.equal(m.params[0]!.optional, false);
  assert.equal(m.params[1]!.type, "Произвольный");
  assert.equal(m.params[1]!.optional, true);
});

test("ТаблицаЗначений.НайтиСтроки: параметр Структура, тип проверяется", () => {
  const src = `Процедура П(Т: ТаблицаЗначений)
	Х = Т.НайтиСтроки(Новый Структура);
КонецПроцедуры`;
  assert.deepEqual(codes(src), []);
  assert.ok(
    codes(`Процедура П(Т: ТаблицаЗначений)
	Х = Т.НайтиСтроки(1);
КонецПроцедуры`).includes("W3000"),
  );
});

test("необязательный параметр: ТЗ.Найти(значение) допустим", () => {
  const src = `Процедура П(Т: ТаблицаЗначений)
	Х = Т.Найти(1);
КонецПроцедуры`;
  assert.ok(!codes(src).includes("W3050"), codes(src).join(","));
});

test("строгая арность: Количество(1) — W3050, Количество() — ok", () => {
  assert.ok(
    codes(`Процедура П(С: Структура)
	К = С.Количество(1);
КонецПроцедуры`).includes("W3050"),
  );
  assert.deepEqual(
    codes(`Процедура П(С: Структура)
	К = С.Количество();
КонецПроцедуры`),
    [],
  );
});

test("Структура.Вставить: неверный тип ключа → W3000", () => {
  const src = `Процедура П(С: Структура)
	С.Вставить(1, 2);
КонецПроцедуры`;
  assert.ok(codes(src).includes("W3000"), codes(src).join(","));
});
