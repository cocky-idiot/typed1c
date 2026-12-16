import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { check } from "../src/checker/checker.js";
import { emit } from "../src/codegen/emitter.js";
import { DiagnosticBag } from "../src/diagnostics.js";

function compile(src: string, strict = false) {
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict, compat: !strict }, diagnostics);
  return { diagnostics, bsl: diagnostics.hasErrors ? "" : emit(file).bsl };
}

function errors(src: string, strict = false): string[] {
  return compile(src, strict).diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message);
}

const HEADER = `Тип ОстаткиГТД = Структура<{ ГТД: Строка, Количество: Число }>;\n`;

test("Массив<Число>.Сортировать((a, b) => a - b) — типы и разворот в слияние (без Сортировать в .bsl)", () => {
  const src = `Процедура П(Ч: Массив<Число>)
	С: Массив<Число> = Ч.Сортировать((a, b) => a - b);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  // Разворот: новый массив, слияние снизу, подстановка лямбды.
  assert.doesNotMatch(bsl, /Сортировать\(/);
  assert.match(bsl, /С = Новый Массив;/);
  assert.match(bsl, /Пока _tsl_\d+ < С\.Количество\(\) Цикл/);
  assert.match(bsl, /Мин\(/);
  // Компаратор подставлен телом лямбды: `... - ... <= 0`.
  assert.match(bsl, / - .* <= 0 Тогда/);
  // Исходный массив не мутируется: копирование `Ч.Получить(...)` → `С.Добавить(...)`.
  assert.match(bsl, /С\.Добавить\(Ч\.Получить\(/);
  // Roundtrip: сгенерированный .bsl разбирается.
  assert.equal(parse("t.bsl", bsl).diagnostics.hasErrors, false);
});

test("Массив<Структура>.Сортировать((a, b) => a.Количество - b.Количество) — лямбда без аннотаций типизируется", () => {
  const src =
    HEADER +
    `Процедура П(М: Массив<ОстаткиГТД>)
	С: Массив<ОстаткиГТД> = М.Сортировать((a, b) => a.Количество - b.Количество);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /\.Количество - .*\.Количество <= 0 Тогда/);
  assert.doesNotMatch(bsl, /Сортировать\(/);
});

test("Сортировка цепочкой: Сортировать(...).Отобразить(...)", () => {
  const src = `Процедура П(Ч: Массив<Число>)
	С: Массив<Число> = Ч.Сортировать((a, b) => a - b).Отобразить((x) => x + 1);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.doesNotMatch(bsl, /Сортировать\(/);
  assert.match(bsl, /Новый Массив;/);
});

test("Возврат Ч.Сортировать(...) и именованная функция-компаратор", () => {
  const src = `Функция Сравнить(А: Число, Б: Число): Число
	Возврат А - Б;
КонецФункции
Функция Ф(Ч: Массив<Число>): Массив<Число>
	Возврат Ч.Сортировать(Сравнить);
КонецФункции`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.doesNotMatch(bsl, /Сортировать\(/);
  assert.match(bsl, /Сравнить\(/);
  assert.match(bsl, /Возврат _tsl_\d+;/);
});

test("Сортировать без компаратора — ошибка (параметр обязателен)", () => {
  const src = `Процедура П(Ч: Массив<Число>)
	С = Ч.Сортировать();
КонецПроцедуры`;
  const e = errors(src);
  assert.ok(e.some((m) => /Ожидалось аргументов: 1/.test(m)), e.join(" | "));
});

test("Компаратор, возвращающий не Число — ошибка", () => {
  const src = `Процедура П(Ч: Массив<Число>)
	С = Ч.Сортировать((a, b) => a > b);
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => /Сортировать/.test(m)), errors(src).join(" | "));
});

test("Компаратор не-функция — ошибка", () => {
  const src = `Процедура П(Ч: Массив<Число>)
	С = Ч.Сортировать(42);
КонецПроцедуры`;
  const e = errors(src);
  // В compat — предупреждение W3000, в strict — ошибка.
  const warn = compile(src).diagnostics.items.map((d) => d.code);
  assert.ok(e.length > 0 || warn.includes("W3000"), warn.join(","));
  assert.ok(errors(src, true).length > 0);
});

test("ТаблицаЗначений.Сортировать(\"Колонка\") — настоящий метод 1С, не разворачивается", () => {
  const src = `Процедура П(ТЗ: ТаблицаЗначений)
	ТЗ.Сортировать("Номенклатура");
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /ТЗ\.Сортировать\("Номенклатура"\);/);
});

test("Сортировка как statement (`М.Сортировать(...);`) разворачивается, вызов не остаётся", () => {
  const src = `Процедура П(Ч: Массив<Число>)
	Ч.Сортировать((a, b) => a - b);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.doesNotMatch(bsl, /Сортировать\(/);
  assert.match(bsl, /Новый Массив;/);
});
