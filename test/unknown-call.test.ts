import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { check } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";

function run(src: string, strict = false) {
  const { file } = parse("t.tsl", src);
  const diagnostics = new DiagnosticBag();
  check(file, { strict, compat: !strict }, diagnostics);
  return diagnostics.items;
}

test("вызов неизвестной функции — предупреждение W3100 (compat)", () => {
  const diags = run(`Процедура П()
	Х = ПроверитьСклад("x");
КонецПроцедуры`);
  assert.ok(
    diags.some((d) => d.code === "W3100" && d.severity === "warning" && /ПроверитьСклад/.test(d.message)),
    JSON.stringify(diags.map((d) => d.code)),
  );
});

test("вызов неизвестной функции — ошибка E3012 (strict)", () => {
  const diags = run(
    `Процедура П()
	Х = ПроверитьСклад("x");
КонецПроцедуры`,
    true,
  );
  assert.ok(
    diags.some((d) => d.code === "E3012" && d.severity === "error" && /ПроверитьСклад/.test(d.message)),
    JSON.stringify(diags.map((d) => d.code)),
  );
});

test("глобальные функции платформы и процедуры модуля без W3100", () => {
  const diags = run(`Процедура Помощь()
КонецПроцедуры

Процедура П()
	Х = СтрДлина("x");
	Сообщить(Х);
	Помощь();
КонецПроцедуры`);
  assert.ok(!diags.some((d) => d.code === "W3100"), JSON.stringify(diags.map((d) => d.code + " " + d.message)));
});

test("процедура модуля, объявленная ниже вызова, известна", () => {
  const diags = run(`Процедура П()
	Помощь();
КонецПроцедуры

Процедура Помощь()
КонецПроцедуры`);
  assert.ok(!diags.some((d) => d.code === "W3100"), JSON.stringify(diags.map((d) => d.code + " " + d.message)));
});

test("конструктор типа, коллекция метаданных — не вызов процедуры", () => {
  const diags = run(`Процедура П()
	С = Новый Структура;
	С.Вставить("А", 1);
	Х = Справочники;
КонецПроцедуры`);
  assert.ok(!diags.some((d) => d.code === "W3100"), JSON.stringify(diags.map((d) => d.code + " " + d.message)));
});

test("неизвестное имя переменной в лямбде — W3101 на acc и cur (compat)", () => {
  const diags = run(`Процедура П(Числа: Массив<Число>)
	СуммаКвадратовЛямбдой = (Числа: Массив<Число>) => Числа.Свернуть((Аккумулятор, ТекущийЭлемент) => acc + cur, 0);
КонецПроцедуры`);
  const unknown = diags.filter((d) => d.code === "W3101").map((d) => /"([^"]+)"/.exec(d.message)?.[1]);
  assert.deepEqual(unknown.sort(), ["acc", "cur"]);
});

test("неизвестное имя переменной — ошибка E3013 (strict)", () => {
  const diags = run(
    `Процедура П()
	Х = ОпятьОпечатка;
КонецПроцедуры`,
    true,
  );
  assert.ok(
    diags.some((d) => d.code === "E3013" && d.severity === "error" && /ОпятьОпечатка/.test(d.message)),
    JSON.stringify(diags.map((d) => d.code)),
  );
});

test("известные имена без W3101: глобальные, параметры, локальные", () => {
  const diags = run(`Процедура П(Числа: Массив<Число>)
	Х = Числа.Размер();
	У = СтрДлина("x") + Х;
	Сообщить(У);
КонецПроцедуры`);
  assert.ok(!diags.some((d) => d.code === "W3101"), JSON.stringify(diags.map((d) => d.code + " " + d.message)));
});

test("вызов неизвестной функции не дублируется W3101 — только W3100", () => {
  const diags = run(`Процедура П()
	Х = ПроверитьСклад("x");
КонецПроцедуры`);
  assert.ok(diags.some((d) => d.code === "W3100"), JSON.stringify(diags.map((d) => d.code)));
  assert.ok(!diags.some((d) => d.code === "W3101"), JSON.stringify(diags.map((d) => d.code)));
});
