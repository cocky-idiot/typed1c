import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { check, Checker } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";
import * as T from "../src/types/types.js";

/** Декларации документа «ВозвратТоваровОтКлиента» (как у tsl decls). */
const DECLS = `
Тип ВозвратТоваровОтКлиентаСсылка = Структура<{
	Дата: Дата,
	Номер: Строка,
	Организация: СправочникСсылка.Организации
}>;
#1c ДокументСсылка.ВозвратТоваровОтКлиента = ВозвратТоваровОтКлиентаСсылка;
#1c ДокументОбъект.ВозвратТоваровОтКлиента = ВозвратТоваровОтКлиентаСсылка;
Тип ВозвратТоваровОтКлиентаМенеджер = ВозвратТоваровОтКлиента.Менеджер;
#1c Документы.ВозвратТоваровОтКлиента = ВозвратТоваровОтКлиентаМенеджер;
Тип СкладыСсылка = Структура<{ Наименование: Строка }>;
#1c СправочникСсылка.Склады = СкладыСсылка;
#1c СправочникОбъект.Склады = СкладыСсылка;
Тип СкладыМенеджер = Склады.Менеджер;
#1c Справочники.Склады = СкладыМенеджер;
`;

function runWithDecls(src: string) {
  const { file, diagnostics } = parse("t.tsl", src);
  const types = file.items.filter((i) => i.kind === "TypeAliasDecl" || i.kind === "PlatformTypeMap");
  const rest = file.items.filter((i) => i.kind !== "TypeAliasDecl" && i.kind !== "PlatformTypeMap");
  const declFile = parse("decls.tsl", DECLS).file;
  const merged = { kind: "SourceFile" as const, file: "t.tsl", items: [...types, ...declFile.items, ...rest], span: file.span };
  new Checker(diagnostics, { strict: true, compat: true, returnCheck: "off" }).checkModule(merged);
  return diagnostics;
}

function run(src: string) {
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false }, diagnostics);
  return diagnostics;
}

test("Документы.X.СоздатьДокумент() → ДокументОбъект.X (а не ДокументСсылка)", () => {
  const src = `Процедура П()
	Д = Документы.ВозвратТоваровОтКлиента.СоздатьДокумент();
	Д.Дата = '20260101';
	Плохо: Число = Д.Номер;
КонецПроцедуры`;
  const d = runWithDecls(src);
  const msgs = d.items.map((x) => `${x.code} ${x.message}`);
  // `Д.Номер` — Строка, присваивание в Число ловим.
  assert.ok(msgs.some((m) => m.startsWith("E3000") && /Строка/.test(m)), msgs.join(" | "));
});

test("Справочники.X.СоздатьЭлемент() → СправочникОбъект.X", () => {
  const src = `Процедура П()
	Э = Справочники.Склады.СоздатьЭлемент();
	Плохо: Число = Э.Наименование;
КонецПроцедуры`;
  const d = runWithDecls(src);
  const msgs = d.items.map((x) => `${x.code} ${x.message}`);
  assert.ok(msgs.some((m) => m.startsWith("E3000") && /Строка/.test(m)), msgs.join(" | "));
});

test("РежимЗаписиДокумента.Запись — встроенное перечисление платформы", () => {
  const src = `Процедура П(Д: ДокументОбъект.ВозвратТоваровОтКлиента)
	Д.РежимЗаписи = РежимЗаписиДокумента.Запись;
КонецПроцедуры`;
  const d = runWithDecls(src);
  const msgs = d.items.map((x) => `${x.code} ${x.message}`);
  assert.ok(!msgs.some((m) => /Неизвестное имя "РежимЗаписиДокумента"/.test(m)), msgs.join(" | "));
  assert.ok(!msgs.some((m) => /E3081/.test(m)), msgs.join(" | "));
});

test("РежимЗаписиДокумента: несуществующее значение — ошибка", () => {
  const d = run(`Процедура П()
	Х = РежимЗаписиДокумента.НетТакого;
КонецПроцедуры`);
  assert.ok(d.items.some((x) => x.code === "E3032"), d.items.map((x) => x.code).join(","));
});

test("платформенные перечисления из синтакс-помощника: ВидСравнения, НаправлениеСортировки", () => {
  const d = run(`Процедура П()
	А = ВидСравнения.Равно;
	Б = НаправлениеСортировки.Возр;
КонецПроцедуры`);
  assert.deepEqual(
    d.items.filter((x) => x.severity === "error").map((x) => x.message),
    [],
  );
});

test("ОбменДанными.Загрузка — стандартное свойство ДокументОбъекта (`ПараметрыОбменаДанными`), Булево", () => {
  const src = `Процедура П()
	ВозвратТоваров = Документы.ВозвратТоваровОтКлиента.СоздатьДокумент();
	ВозвратТоваров.ОбменДанными.Загрузка = Истина;
	Плохо: Число = ВозвратТоваров.ОбменДанными.Загрузка;
КонецПроцедуры`;
  const d = runWithDecls(src);
  const msgs = d.items.map((x) => `${x.code} ${x.message}`);
  assert.ok(!msgs.some((m) => /E3032/.test(m) || /ОбменДанными/.test(m)), msgs.join(" | "));
  assert.ok(msgs.some((m) => m.startsWith("E3000") && /Булево/.test(m)), msgs.join(" | "));
});

test("Записать(РежимЗаписиДокумента.Запись): перечисление принимается параметром платформенного метода", () => {
  const src = `Процедура П()
	ВозвратТоваров = Документы.ВозвратТоваровОтКлиента.СоздатьДокумент();
	ВозвратТоваров.Записать(РежимЗаписиДокумента.Запись);
	ВозвратТоваров.Записать(123);
КонецПроцедуры`;
  const d = runWithDecls(src);
  const msgs = d.items.map((x) => `${x.code} ${x.message}`);
  assert.ok(!msgs.some((m) => /стр3/.test(m)), msgs.join(" | "));
  assert.ok(msgs.some((m) => m.startsWith("E3000") && /Число/.test(m)), msgs.join(" | "));
});
