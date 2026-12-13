import { test } from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/compile.js";

/**
 * Привязки деклараций могут ссылаться вперёд (`XСсылка` → реквизит
 * `YСсылкаДанные`, чей псевдоним объявлен ниже). Это не «Неизвестный тип»,
 * а «пока неизвестно» — реквизиты XY проверяются, если известны.
 */
const DECLS = `
Тип КалендариСсылка = Структура<{ Наименование: Строка }>;
Тип СкладыСсылка = Структура<{ Наименование: Строка, Календарь: КалендариСсылкаДанные }>;
#1c СправочникСсылка.Склады = СкладыСсылка;
#1c СправочникСсылка.КалендариДанные = КалендариСсылка;
`;

function codes(src: string): { severity: string; code: string; message: string }[] {
  return compile(src, { compat: true, decls: DECLS, returnCheck: "off" }).diagnostics.map((d) => ({
    severity: d.severity,
    code: d.code,
    message: d.message,
  }));
}

test("вперёд-ссылки в декларациях не дают E3081", () => {
  const ds = codes(`
Процедура П(Н: СправочникСсылка.Склады)
	Сообщить(Н.Наименование);
КонецПроцедуры`);
  assert.ok(!ds.some((d) => d.code === "E3081"), JSON.stringify(ds));
});

test("реквизиты известны: опечатка в Наименование — ошибка", () => {
  const ds = codes(`
Процедура П(Н: СправочникСсылка.Склады)
	Сообщить(Н.НаименованиеОпечатка);
КонецПроцедуры`);
  assert.ok(ds.some((d) => d.severity === "error" && /не содержит/.test(d.message)), JSON.stringify(ds));
});
