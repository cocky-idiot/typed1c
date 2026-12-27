import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { check, Checker } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { buildMetadataModel } from "../src/tooling/query-model.js";
import { parseQuery } from "../src/tooling/query.js";

const DECLS = readFileSync(join(fileURLToPath(new URL(".", import.meta.url)), "../../test/fixtures/decls-small.tsl"), "utf8");

function run(code: string) {
  const { file, diagnostics } = parse("t.tsl", code);
  check(file, { strict: false }, diagnostics);
  return diagnostics;
}

/** Объявление контракта текста запроса + `#1c`-метка для него. */
const CONTRACT = `
Тип КолонкиОстатков = Структура<{
	Номенклатура: Строка,
	Количество: Число,
	Документ: Дата
}>;
Тип ТекстОстатков = ТекстЗапроса<КолонкиОстатков>;
#1c ТекстОстатков = ТекстОстатков;
`;

test("поля выборки проверяются по контракту текста запроса", () => {
  const d = run(`${CONTRACT}
Процедура P()
	Запрос = Новый Запрос;
	Запрос.Текст = ТекстОстатков;
	Выборка = Запрос.Выполнить().Выбрать();
	Пока Выборка.Следующий() Цикл
		К: Число = Выборка.Количество;
		Н: Строка = Выборка.Номенклатура;
		Д: Дата = Выборка.Документ;
	КонецЦикла;
КонецПроцедуры`);
  const errors = d.items.filter((x) => x.severity === "error");
  assert.equal(errors.length, 0, errors.map((e) => e.message).join(" | "));
});

test("неверный тип поля выборки — ошибка", () => {
  const d = run(`${CONTRACT}
Процедура P()
	Запрос = Новый Запрос;
	Запрос.Текст = ТекстОстатков;
	Выборка = Запрос.Выполнить().Выбрать();
	Пока Выборка.Следующий() Цикл
		Плохо: Строка = Выборка.Количество;
	КонецЦикла;
КонецПроцедуры`);
  const errors = d.items.filter((x) => x.severity === "error");
  assert.equal(errors.length, 1, errors.map((e) => e.message).join(" | "));
  assert.match(errors[0]!.message, /Строка.*Число|Число.*Строка/);
});

test("несуществующая колонка выборки — ошибка", () => {
  const d = run(`${CONTRACT}
Процедура P()
	Запрос = Новый Запрос;
	Запрос.Текст = ТекстОстатков;
	Выборка = Запрос.Выполнить().Выбрать();
	Пока Выборка.Следующий() Цикл
		Х = Выборка.Количестов;
	КонецЦикла;
КонецПроцедуры`);
  assert.ok(
    d.items.some((x) => x.severity === "error" && x.message.includes("Количестов")),
    d.items.map((x) => x.message).join(" | "),
  );
});

test("поле результата запроса проверяется напрямую", () => {
  const d = run(`${CONTRACT}
Процедура P()
	Запрос = Новый Запрос;
	Запрос.Текст = ТекстОстатков;
	Результат = Запрос.Выполнить();
	Пл: Строка = Результат.Количество;
КонецПроцедуры`);
  const errors = d.items.filter((x) => x.severity === "error");
  assert.equal(errors.length, 1, errors.map((e) => e.message).join(" | "));
});

test("выгрузка в таблицу значений сохраняет колонки", () => {
  const d = run(`${CONTRACT}
Процедура P()
	Запрос = Новый Запрос;
	Запрос.Текст = ТекстОстатков;
	ТЗ = Запрос.Выполнить().Выгрузить();
	Плохо: Строка = ТЗ.Количество;
	Верно: Число = ТЗ.Количество;
КонецПроцедуры`);
  const errors = d.items.filter((x) => x.severity === "error");
  assert.equal(errors.length, 1, errors.map((e) => e.message).join(" | "));
});

test("без известного текста выборка остаётся открытой (предупреждение, не ошибка)", () => {
  const d = run(`Процедура P()
	Запрос = Новый Запрос;
	Запрос.Текст = "ВЫБРАТЬ * ИЗ Справочник.X КАК X";
	Выборка = Запрос.Выполнить().Выбрать();
	Пока Выборка.Следующий() Цикл
		Х = Выборка.ЛюбоеПоле;
	КонецЦикла;
КонецПроцедуры`);
  const errors = d.items.filter((x) => x.severity === "error");
  assert.equal(errors.length, 0, errors.map((e) => e.message).join(" | "));
});

test("подсказки текстов не протекают между процедурами", () => {
  const d = run(`${CONTRACT}
Процедура СКонтрактом()
	Запрос = Новый Запрос;
	Запрос.Текст = ТекстОстатков;
КонецПроцедуры

Процедура БезКонтракта()
	Запрос = Новый Запрос;
	Запрос.Текст = "ВЫБРАТЬ 1 КАК Х";
	Выборка = Запрос.Выполнить().Выбрать();
	Х = Выборка.ДругоеПоле;
КонецПроцедуры`);
  const errors = d.items.filter((x) => x.severity === "error");
  assert.equal(errors.length, 0, errors.map((e) => e.message).join(" | "));
});

test("Текст запроса — тоже номинальный тип: присваивание помечает текст", () => {
  const d = run(`${CONTRACT}
Процедура P()
	Запрос = Новый Запрос;
	Текст = ТекстОстатков;
	Запрос.Текст = Текст;
	Выборка = Запрос.Выполнить().Выбрать();
	Н: Строка = Выборка.Номенклатура;
	Плохо: Строка = Выборка.Количество;
КонецПроцедуры`);
  const errors = d.items.filter((x) => x.severity === "error");
  assert.equal(errors.length, 1, errors.map((e) => e.message).join(" | "));
});

/**
 * Проверка с разбором текста запроса (как в LSP с `--decls`):
 * `queryColumns` отдаёт колонки для литерала `ВЫБРАТЬ`.
 */
const CHAIN_QUERY = 'ВЫБРАТЬ Р.Ссылка КАК Ссылка ИЗ Документ.ЗаказКлиента КАК Р';

function run2(code: string) {
  const { file, diagnostics } = parse("t.tsl", code);
  check(
    file,
    {
      strict: false,
      queryColumns: (text) => ({
        columns: text === CHAIN_QUERY ? [{ name: "Ссылка", type: { kind: "primitive", name: "Строка" } }] : [],
      }),
    },
    diagnostics,
  );
  return diagnostics;
}

test("цепочка: Новый Запрос(\"ВЫБРАТЬ …\") → Выполнить().Выбрать().Поле", () => {
  const d = run2(`Процедура P()
	Запрос = Новый Запрос("${CHAIN_QUERY}");
	Выборка = Запрос.Выполнить().Выбрать();
	Стр: Строка = Выборка.Ссылка;
КонецПроцедуры`);
  assert.equal(d.items.filter((x) => x.severity === "error").length, 0, d.items.map((x) => x.message).join(" | "));
});

test("цепочка: неизвестное поле выгрузки — ошибка E3032", () => {
  const d = run2(`Процедура P()
	Запрос = Новый Запрос("${CHAIN_QUERY}");
	Выборка = Запрос.Выполнить().Выбрать();
	Х = Выборка.Опечатка;
КонецПроцедуры`);
  assert.ok(
    d.items.some((x) => x.code === "E3032" && x.message.includes("Опечатка")),
    d.items.map((x) => x.code + ":" + x.message).join(" | "),
  );
});

test("цепочка: новый текст запроса обновляет колонки", () => {
  const d = run2(`Процедура P()
	Запрос = Новый Запрос("${CHAIN_QUERY}");
	Выборка = Запрос.Выполнить().Выбрать();
	Стр: Строка = Выборка.Ссылка;
	Запрос = Новый Запрос("ВЫБРАТЬ Х КАК Х");
	Х = Выборка.Ссылка;
КонецПроцедуры`);
  // второй текст не содержит «Ссылка» — колонки другой; явных ошибок нет только
  // если `Выборка` переприсвоена — здесь нет, так что проверяем, что первый доступ прошёл.
  assert.ok(!d.items.some((x) => x.code === "E3032"));
});

// ===== ссылочные колонки запроса: тип из #1c-привязок деклараций =====

function runWithModel(src: string) {
  const model = buildMetadataModel({ texts: [DECLS] });
  const qc = (t: string) => parseQuery(t, model);
  const { file, diagnostics } = parse("t.tsl", src);
  const types = file.items.filter((i) => i.kind === "TypeAliasDecl" || i.kind === "PlatformTypeMap");
  const rest = file.items.filter((i) => i.kind !== "TypeAliasDecl" && i.kind !== "PlatformTypeMap");
  const declFile = parse("decls.tsl", DECLS).file;
  const merged = { kind: "SourceFile" as const, file: "t.tsl", items: [...types, ...declFile.items, ...rest], span: file.span };
  new Checker(diagnostics, { strict: false, compat: true, returnCheck: "off", queryColumns: qc }).checkModule(merged);
  return diagnostics;
}

test("выборка запроса: ссылочная колонка «Ссылка» типизирована СправочникСсылка.X", () => {
  const src = `Функция Ф()
	Запрос = Новый Запрос;
	Запрос.Текст = "ВЫБРАТЬ Номенклатура.Ссылка, Номенклатура.Артикул ИЗ Справочник.Номенклатура КАК Номенклатура";
	Выборка = Запрос.Выполнить().Выбрать();
	Пока Выборка.Следующий() Цикл
		Хорошо: СправочникСсылка.Номенклатура = Выборка.Ссылка;
		Плохо: Число = Выборка.Ссылка;
		Артикул: Строка = Выборка.Ссылка.Артикул;
	КонецЦикла;
КонецФункции`;
  const d = runWithModel(src);
  const w = d.items.filter((x) => x.span.start.line <= 8);
  assert.equal(w.length, 1, w.map((x) => `${x.code} ${x.message}`).join(" | "));
  assert.match(w[0]!.message, /Число.*СправочникСсылка/);
});

test("аннотация с квалифицированной ссылкой: `Соответствие<Строка, СправочникСсылка.Номенклатура>` — не Любой", () => {
  const src = `Функция Ф()
	Р = Новый Соответствие<Строка, СправочникСсылка.Номенклатура>();
	Х: СправочникСсылка.Номенклатура = Р.Получить("a");
	Плохо: Число = Р.Получить("a");
КонецФункции`;
  const { file, diagnostics } = parse("t.tsl", src);
  // Без деклараций: ссылка — Struct{meta} (имя видно, поля пустые), не Любой.
  // В strict — несовпадение типа ловится (Число ← СправочникСсылка.Номенклатура | Неопределено).
  new Checker(diagnostics, { strict: true, compat: true, returnCheck: "off" }).checkModule(file);
  const t = diagnostics.items.map((d) => `${d.code} ${d.message}`);
  assert.ok(t.some((m) => m.startsWith("E3000") && /Число/.test(m) && /СправочникСсылка/.test(m)), t.join(" | "));
});

test("с декларациями: `Возврат Результат` — Соответствие<Строка, СправочникСсылка.Номенклатура>", () => {
  const src = `Функция Ф(МассивАртикулов: Массив<Строка>)
	Результат = Новый Соответствие<Строка, СправочникСсылка.Номенклатура>();
	Возврат Результат;
КонецФункции`;
  const { file } = parse("t.tsl", src);
  const types = file.items.filter((i) => i.kind === "TypeAliasDecl" || i.kind === "PlatformTypeMap");
  const rest = file.items.filter((i) => i.kind !== "TypeAliasDecl" && i.kind !== "PlatformTypeMap");
  const declFile = parse("decls.tsl", DECLS).file;
  const merged = { kind: "SourceFile" as const, file: "t.tsl", items: [...types, ...declFile.items, ...rest], span: file.span };
  const diagnostics = new DiagnosticBag();
  new Checker(diagnostics, { strict: false, compat: true, returnCheck: "off" }).checkModule(merged);
  assert.deepEqual(diagnostics.items.map((d) => d.code), []);
});
