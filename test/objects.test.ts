import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { check } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";

function run(src: string): DiagnosticBag {
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false }, diagnostics);
  return diagnostics;
}

function errors(src: string): string[] {
  return run(src)
    .items.filter((d) => d.severity === "error")
    .map((d) => d.message);
}

test("Запрос methods are typed", () => {
  const src = `
Процедура P(Текст: Строка)
  З: Запрос = Новый Запрос;
  З.Текст = Текст;
  Рез = З.Выполнить();
  В = Рез.Выбрать();
  Пока В.Следующий() Цикл
    Сообщить(В.Номенклатура);
  КонецЦикла;
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("ТаблицаЗначений row value is a named object", () => {
  const src = `
Процедура P()
  ТЗ: ТаблицаЗначений = Новый ТаблицаЗначений;
  Стр = ТЗ.Добавить();
  N: Число = ТЗ.Количество();
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("Файл properties and wrong assignment are detected", () => {
  const src = `
Процедура P()
  Ф: Файл = Новый Файл("x");
  S: Строка = Ф.ПолноеИмя;
  N: Число = Ф.ПолноеИмя;
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => m.includes("Строка") && m.includes("Число")));
});

test("unknown argument count on platform method is a warning (W3050)", () => {
  // Сигнатуры платформы в MVP неполны — несовпадение арности не должно быть
  // ошибкой на валидном 1С (иначе `.bsl` нельзя проверять как `.tsl`).
  const src = `
Процедура P()
  З: Запрос = Новый Запрос;
  З.УстановитьПараметр(1);
КонецПроцедуры`;
  const d = run(src);
  assert.ok(d.items.some((x) => x.code === "W3050" && x.message.includes("Арность вызова")));
  assert.ok(!errors(src).some((m) => m.includes("Арность")));
});
