import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { Checker } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";

/** Диагностики: compat=true по умолчанию (обычный 1С-код); strict — жёсткий режим. */
function run(src: string, strict = false) {
  const { file } = parse("t.tsl", src);
  const diagnostics = new DiagnosticBag();
  new Checker(diagnostics, { strict, compat: !strict, returnCheck: "off" }).checkModule(file);
  return diagnostics.items;
}
const codes = (src: string, strict = false) => run(src, strict).map((d) => d.code);

test("вызов значения-числа — W3104 (compat) / E3016 (strict)", () => {
  const src = `Процедура П()
	Ч: Число = 1;
	Ч();
КонецПроцедуры`;
  assert.ok(codes(src).includes("W3104"), codes(src).join(","));
  assert.ok(codes(src, true).includes("E3016"), codes(src, true).join(","));
});

test("вызов свойства-числа структуры — W3106 (compat) / E3018 (strict)", () => {
  const src = `Процедура П()
	С = Новый Структура("Поле", 1);
	С.Поле();
КонецПроцедуры`;
  assert.ok(codes(src).includes("W3106"), codes(src).join(","));
  assert.ok(codes(src, true).includes("E3018"), codes(src, true).join(","));
});

test("Новый НеизвестныйТип — W3105 (compat) / E3017 (strict)", () => {
  const src = `Процедура П()
	Х = Новый НеизвестныйТип;
КонецПроцедуры`;
  assert.ok(codes(src).includes("W3105"), codes(src).join(","));
  assert.ok(codes(src, true).includes("E3017"), codes(src, true).join(","));
});

test("известные типы в Новый — без W3105", () => {
  const src = `Процедура П()
	С = Новый Структура;
	М = Новый Массив;
	З = Новый Запрос;
	Т = Новый ТаблицаЗначений;
	О = Новый ОписаниеТипов("Число");
КонецПроцедуры`;
  assert.ok(!codes(src).includes("W3105"), codes(src).join(","));
});

test("индекс у числа и строки — W3103 / E3015", () => {
  const num = `Процедура П()
	Ч: Число = 1;
	Х = Ч[0];
КонецПроцедуры`;
  const str = `Процедура П()
	С: Строка = "x";
	Х = С[0];
КонецПроцедуры`;
  assert.ok(codes(num).includes("W3103"), codes(num).join(","));
  assert.ok(codes(str).includes("W3103"), codes(str).join(","));
  assert.ok(codes(num, true).includes("E3015"), codes(num, true).join(","));
});

test("индекс массива и соответствия — без W3103", () => {
  const src = `Процедура П(М: Массив<Число>, С: Соответствие<Строка, Число>)
	Х = М[0];
	У = С["а"];
КонецПроцедуры`;
  assert.ok(!codes(src).includes("W3103"), codes(src).join(","));
});

test("условие Если не Булево — W3000 / E3000", () => {
  const src = `Процедура П()
	Если 1 Тогда
	КонецЕсли;
КонецПроцедуры`;
  assert.ok(codes(src).includes("W3000"), codes(src).join(","));
  assert.ok(codes(src, true).includes("E3000"), codes(src, true).join(","));
});

test("Если с Булевым сравнением — без диагностики", () => {
  const src = `Процедура П(Ч: Число)
	Если Ч > 0 Тогда
	КонецЕсли;
КонецПроцедуры`;
  assert.deepEqual(codes(src), []);
});

test("условие тернарника не Булево — W3000 / E3000", () => {
  const src = `Процедура П()
	Х = ?(1, 2, 3);
КонецПроцедуры`;
  assert.ok(codes(src).includes("W3000"), codes(src).join(","));
  assert.ok(codes(src, true).includes("E3000"), codes(src, true).join(","));
});

test("?(Истина, 1, 2) — без диагностики", () => {
  const src = `Процедура П()
	Х = ?(Истина, 1, 2);
КонецПроцедуры`;
  assert.deepEqual(codes(src), []);
});

test("Для Каждого по числу — W3102 / E3014", () => {
  const src = `Процедура П()
	Для Каждого Х Из 1 Цикл
	КонецЦикла;
КонецПроцедуры`;
  assert.ok(codes(src).includes("W3102"), codes(src).join(","));
  assert.ok(codes(src, true).includes("E3014"), codes(src, true).join(","));
});

test("Для Каждого по массиву и таблице — без W3102", () => {
  const src = `Процедура П(М: Массив<Число>)
	Для Каждого Э Из М Цикл
		Сообщить(Э);
	КонецЦикла;
	Т = Новый ТаблицаЗначений;
	Для Каждого Стр Из Т Цикл
	КонецЦикла;
КонецПроцедуры`;
  assert.ok(!codes(src).includes("W3102"), codes(src).join(","));
});
