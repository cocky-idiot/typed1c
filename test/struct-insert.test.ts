import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { Checker } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";

function run(src: string, strict = false) {
  const { file } = parse("t.tsl", src);
  const diagnostics = new DiagnosticBag();
  new Checker(diagnostics, { strict, compat: !strict, returnCheck: "off" }).checkModule(file);
  return diagnostics.items;
}
const codes = (src: string, strict = false) => run(src, strict).map((d) => d.code);

test("структура из .Вставить типизируется и возвращается из функции", () => {
  const src = `Функция ВернутьТипизированнуюСтуктуру()
	Результат = Новый Структура();
	Результат.Вставить("ЧислоЖоп", 3);
	Результат.вставить("РазмерЖоп", 2);
	Возврат Результат
КонецФункции

Процедура Тест()
	ХЗ = ВернутьТипизированнуюСтуктуру();
	М = ХЗ.ЧислоЖоп + ХЗ.РазмерЖоп;
	Сообщить(М);
КонецПроцедуры`;
  assert.deepEqual(codes(src), []);
  assert.deepEqual(codes(src, true), []);
});

test("поля .Вставить доступны как свойства с типом значения", () => {
  const src = `Процедура Тест()
	С = Новый Структура();
	С.Вставить("Число", 3);
	С.Вставить("Строка", "x");
	Ч: Число = С.Число;
	Т: Строка = С.Строка;
КонецПроцедуры`;
  assert.deepEqual(codes(src), []);
});

test("опечатка в поле типизированной структуры — ошибка E3032", () => {
  const src = `Процедура Тест()
	С = Новый Структура();
	С.Вставить("Число", 3);
	Сообщить(С.НетТакого);
КонецПроцедуры`;
  assert.ok(codes(src).includes("E3032"), codes(src).join(","));
});

test("открытая структура без полей — по-прежнему W3081 (compat)", () => {
  const src = `Процедура Тест()
	С = Новый Структура;
	Сообщить(С.А);
КонецПроцедуры`;
  assert.ok(codes(src).includes("W3081"), codes(src).join(","));
});

test(".Вставить с нелитеральным именем — состав открыт (W3081)", () => {
  const src = `Процедура Тест(Имя: Строка)
	С = Новый Структура;
	С.Вставить(Имя, 1);
	Сообщить(С.А);
КонецПроцедуры`;
  assert.ok(codes(src).includes("W3081"), codes(src).join(","));
});
