import { test } from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/compile.js";

// Минимальные «декларации конфигурации»: как их пишет `tsl decls`.
const DECLS = `
Тип СкладыСсылка = Структура<{ Наименование: Строка, Код: Строка }>;
#1c СправочникСсылка.Склады = СкладыСсылка;
Тип ДокументСсылка.Продажа = Структура<{ Номер: Строка }>;
Тип СкладыМенеджер = Структура<{
	НайтиПоНаименованию: (Наименование: Строка, Флаг: Булево) => СправочникСсылка.Склады,
	ПустаяСсылка: () => СправочникСсылка.Склады
}>;
#1c Справочники.Склады = СкладыМенеджер;
Тип ВариантыОбеспеченияЗначения = Структура<{ Отгрузить: ВариантыОбеспеченияЗначение }>;
`;

function diagnostics(src: string, compat = true): { severity: string; message: string }[] {
  return compile(src, { compat, decls: DECLS, returnCheck: "off" }).diagnostics.map((d) => ({
    severity: d.severity,
    message: d.message,
  }));
}

test("декларации подключаются к проверке (реквизит ссылки известен)", () => {
  const ds = diagnostics(`
Процедура П(Н: СправочникСсылка.Склады)
	Х: Строка = Н.Наименование;
КонецПроцедуры`);
  assert.ok(!ds.some((d) => d.severity === "error"), ds.map((d) => d.message).join("\n"));
});

test("несуществующий реквизит из деклараций — ошибка", () => {
  const ds = diagnostics(`
Процедура П(Н: СправочникСсылка.Склады)
	Х = Н.ТакогоРеквизитаНет;
КонецПроцедуры`);
  assert.ok(ds.some((d) => d.severity === "error" && /не содержит/.test(d.message)), JSON.stringify(ds));
});

test("Справочники.X — менеджер с методами из деклараций", () => {
  const ds = diagnostics(`
Процедура П()
	М = Справочники.Склады;
	С = М.НайтиПоНаименованию("Склад", Истина);
	Сообщить(С.Наименование);
КонецПроцедуры`);
  assert.ok(!ds.some((d) => d.severity === "error"), ds.map((d) => d.message).join("\n"));
});

test("Новый СправочникСсылка.X: реквизиты из деклараций известны", () => {
  const ds = diagnostics(`
Процедура П()
	С = Новый СправочникСсылка.Склады;
	Сообщить(С.Наименование);
КонецПроцедуры`);
  assert.ok(!ds.some((d) => d.severity === "error"), JSON.stringify(ds));
});

test("грубая опечатка в реквизите метаданных ловится без compat", () => {
  const ds = diagnostics(`
Процедура П(Н: СправочникСсылка.Склады)
	Х = Н.ЭтоТочноОпечатка;
КонецПроцедуры`, false);
  assert.ok(ds.some((d) => d.severity === "error" && /не содержит/.test(d.message)), JSON.stringify(ds));
});
