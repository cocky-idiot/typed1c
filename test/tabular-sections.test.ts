import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { Checker } from "../src/checker/checker.js";
import * as T from "../src/types/types.js";
import { DiagnosticBag } from "../src/diagnostics.js";

/** Декларации документа с табличной частью `Товары` (как у tsl decls). */
const DECLS = `
Тип ВозвратТоваровОтКлиентаТабличнаяЧасть_Товары = Структура<{
	Номенклатура: СправочникСсылка.Номенклатура,
	Количество: Число,
	СуммаСНДС: Число
}>;
Тип ВозвратТоваровОтКлиентаСсылка = Структура<{
	Дата: Дата,
	Номер: Строка
}>;
#1c ДокументСсылка.ВозвратТоваровОтКлиента = ВозвратТоваровОтКлиентаСсылка;
#1c ДокументОбъект.ВозвратТоваровОтКлиента = ВозвратТоваровОтКлиентаСсылка;
#1c Документ.ВозвратТоваровОтКлиента.Товары = ВозвратТоваровОтКлиентаТабличнаяЧасть_Товары;
Тип ВозвратТоваровОтКлиентаМенеджер = ВозвратТоваровОтКлиента.Менеджер;
#1c Документы.ВозвратТоваровОтКлиента = ВозвратТоваровОтКлиентаМенеджер;
Тип РеализацияСсылка = Структура<{ Номер: Строка }>;
#1c ДокументСсылка.Реализация = РеализацияСсылка;
#1c ДокументОбъект.Реализация = РеализацияСсылка;
`;

function run(src: string, strict = true) {
  const { file, diagnostics } = parse("t.tsl", src);
  const types = file.items.filter((i) => i.kind === "TypeAliasDecl" || i.kind === "PlatformTypeMap");
  const rest = file.items.filter((i) => i.kind !== "TypeAliasDecl" && i.kind !== "PlatformTypeMap");
  const declFile = parse("decls.tsl", DECLS).file;
  const merged = { kind: "SourceFile" as const, file: "t.tsl", items: [...types, ...declFile.items, ...rest], span: file.span };
  new Checker(diagnostics, { strict, compat: true, returnCheck: "off" }).checkModule(merged);
  return diagnostics;
}

test("ДокументОбъект.X.Товары — табличная часть (`ТаблицаЗначений<{…}>`), Итог/Очистить работают", () => {
  const d = run(`Процедура П()
	ВозвратТоваров = Документы.ВозвратТоваровОтКлиента.СоздатьДокумент();
	Сумма = ВозвратТоваров.Товары.Итог("СуммаСНДС");
	ВозвратТоваров.Товары.Очистить();
КонецПроцедуры`);
  const errs = d.items.filter((x) => x.severity === "error").map((x) => `${x.code} ${x.message}`);
  assert.deepEqual(errs, []);
});

test("ТЧ: колонки строки известны — опечатка в колонке — ошибка", () => {
  const d = run(`Процедура П()
	ВозвратТоваров = Документы.ВозвратТоваровОтКлиента.СоздатьДокумент();
	Х = ВозвратТоваров.Товары.НетТакойКолонки;
КонецПроцедуры`);
  const errs = d.items.filter((x) => x.severity === "error").map((x) => `${x.code} ${x.message}`);
  assert.ok(errs.some((m) => /E3033/.test(m)), errs.join(" | "));
});

test("ТЧ: Для Каждого по Товары — строка с колонками", () => {
  const src = `Процедура П(Д: ДокументОбъект.ВозвратТоваровОтКлиента)
	Для Каждого Стр Из Д.Товары Цикл
		Плохо: Строка = Стр.СуммаСНДС;
	КонецЦикла;
КонецПроцедуры`;
  const d = run(src);
  const errs = d.items.filter((x) => x.severity === "error").map((x) => `${x.code} ${x.message}`);
  assert.ok(errs.some((m) => m.startsWith("E3000") && /Число/.test(m)), errs.join(" | "));
});

test("ТЧ есть у объекта (ДокументОбъект.X), но не у ссылки (ДокументСсылка.X)", () => {
  const src = `Процедура П(Д: ДокументСсылка.ВозвратТоваровОтКлиента)
	Х = Д.Товары;
КонецПроцедуры`;
  const d = run(src);
  const errs = d.items.filter((x) => x.severity === "error").map((x) => `${x.code} ${x.message}`);
  assert.ok(errs.some((m) => /E3032/.test(m)), errs.join(" | "));
});

test("ТЧ: тип поля Товары — ТаблицаЗначений<…> (колонки из ТЧ)", () => {
  const src = `Процедура П(Д: ДокументОбъект.ВозвратТоваровОтКлиента)
	Т = Д.Товары;
КонецПроцедуры`;
  const { file } = parse("t.tsl", src);
  const types = file.items.filter((i) => i.kind === "TypeAliasDecl" || i.kind === "PlatformTypeMap");
  const rest = file.items.filter((i) => i.kind !== "TypeAliasDecl" && i.kind !== "PlatformTypeMap");
  const declFile = parse("decls.tsl", DECLS).file;
  const merged = { kind: "SourceFile" as const, file: "t.tsl", items: [...types, ...declFile.items, ...rest], span: file.span };
  const obs: { text: string; type: T.Type }[] = [];
  const bag = new DiagnosticBag();
  new Checker(bag, {
    strict: true,
    compat: true,
    returnCheck: "off",
    onType: (span, t) => obs.push({ text: src.slice(span.start.offset, span.end.offset), type: t }),
  }).checkModule(merged);
  const t = [...obs].reverse().find((o) => o.text === "Т");
  assert.ok(t, "нет наблюдения на Т");
  const s = T.typeToString(t!.type);
  assert.match(s, /^ТаблицаЗначений<\{/);
  assert.match(s, /СуммаСНДС: Число/);
});

test("Итог(...) → Число | Неопределено; `?? 0` даёт Число (колонка Сумма — Число)", () => {
  const src = `Процедура П()
	ВозвратТоваров = Документы.ВозвратТоваровОтКлиента.СоздатьДокумент();
	СуммаВозврата = ВозвратТоваров.Товары.Итог("СуммаСНДС");
	Расшифровка = ВозвратТоваров.Товары.Добавить();
	Расшифровка.СуммаСНДС = СуммаВозврата ?? 0;
КонецПроцедуры`;
  const d = run(src);
  const errs = d.items.filter((x) => x.severity === "error").map((x) => `${x.code} ${x.message}`);
  assert.deepEqual(errs, []);
});

test("Итог(...) без `??`: присваивание в Число ловит Неопределено", () => {
  const src = `Процедура П()
	ВозвратТоваров = Документы.ВозвратТоваровОтКлиента.СоздатьДокумент();
	СуммаВозврата = ВозвратТоваров.Товары.Итог("СуммаСНДС");
	Расшифровка = ВозвратТоваров.Товары.Добавить();
	Расшифровка.СуммаСНДС = СуммаВозврата;
КонецПроцедуры`;
  const d = run(src);
  const errs = d.items.filter((x) => x.severity === "error").map((x) => `${x.code} ${x.message}`);
  assert.ok(errs.some((m) => m.startsWith("E3000") && /Неопределено/.test(m)), errs.join(" | "));
});
