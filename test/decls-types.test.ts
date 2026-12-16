import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parse } from "../src/parser/parser.js";
import { check } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";

// Фикстура лежит в исходниках (не копируется в dist сборкой).
const DECLS = readFileSync(
  join(fileURLToPath(new URL(".", import.meta.url)), "../../test/fixtures/decls-small.tsl"),
  "utf8",
);

function checkCombined(userCode: string) {
  const { file, diagnostics } = parse("t.tsl", userCode + "\n" + DECLS);
  check(file, { strict: false }, diagnostics);
  return diagnostics;
}

test("декларации из конфигурации генерируют типы и привязки #1c", () => {
  assert.match(DECLS, /^#1c СправочникСсылка\.Номенклатура = НоменклатураСсылка;$/m);
  assert.match(DECLS, /Тип НоменклатураСсылка = Структура<\{/);
});

test("реквизиты справочника проверяются по типу", () => {
  const d = checkCombined(`Процедура P(Н: СправочникСсылка.Номенклатура)
	А: Строка = Н.Артикул;
	Плохо: Число = Н.Артикул;
КонецПроцедуры`);
  const errors = d.items.filter((x) => x.severity === "error");
  assert.equal(errors.length, 1, errors.map((e) => e.message).join(" | "));
  assert.match(errors[0]!.message, /Число.*Строка/);
});

test("несуществующий реквизит — ошибка", () => {
  const d = checkCombined(`Процедура P(Н: СправочникСсылка.Номенклатура)
	Х = Н.ТакогоРеквизитаНет;
КонецПроцедуры`);
  assert.ok(d.items.some((x) => x.severity === "error" && x.message.includes("не содержит")));
});

test("перечисление: значения и их поля проверяются", () => {
  const d = checkCombined(`Процедура P()
	Значение = Перечисления.ВариантыОбеспечения.Отгрузить;
	Имя: Строка = Значение.Имя;
	Плохо: Число = Значение.Имя;
	Нет = Перечисления.ВариантыОбеспечения.НетТакогоЗначения;
КонецПроцедуры`);
  const errs = d.items.filter((x) => x.severity === "error");
  assert.equal(errs.length, 2, errs.map((e) => e.message).join(" | "));
  assert.ok(errs.some((m) => /Число.*Строка/.test(m.message)));
  assert.ok(errs.some((m) => /не содержит/.test(m.message)));
});

test("рекурсивные ссылки между структурами не зацикливаются", () => {
  const src = `Тип А = Структура<{ Поле: Б }>;
Тип Б = Структура<{ Поле: А }>;
Процедура P(X: А)
КонецПроцедуры`;
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false }, diagnostics);
  assert.equal(diagnostics.errorCount, 0);
});

test("стандартные методы вида ссылки/объекта: МоментВремени, ПолучитьОбъект, УникальныйИдентификатор", () => {
  const src = `Процедура P(Н: СправочникСсылка.Номенклатура)
	О = Н.ПолучитьОбъект();
	О.Артикул = "A1";
	О.Записать();
	Плохо: Число = О.Артикул;
	Ид = Н.УникальныйИдентификатор();
КонецПроцедуры
`;
  const d = checkCombined(src);
  // тип реквизита объекта проверяется (Артикул: Строка → Число — несовпадение).
  assert.ok(d.items.some((x) => (x.code === "E3000" || x.code === "W3000") && /Плохо/.test(x.message)), d.items.map((x) => x.code + " " + x.message).join(" | "));
  const userLines = src.split("\n").length;
  const errs = d.items.filter((x) => x.span.start.line <= userLines && (x.code === "E3031" || x.code === "E3033" || x.code === "W3033" || x.code === "W3081"));
  assert.equal(errs.length, 0, errs.map((e) => `${e.code} ${e.message}`).join(" | "));
});

test("методы вида без объектов в декларациях: ДокументОбъект.МоментВремени", () => {
  const decls = [
    "Тип РеалСсылка = Структура<{ Дата: Дата, Номер: Строка }>;",
    "#1c ДокументСсылка.Реал = РеалСсылка;",
    "#1c ДокументОбъект.Реал = РеалСсылка;",
  ].join("\n");
  const src = `Функция П(Р: ДокументОбъект.Реал)
	З = Новый Запрос;
	З.УстановитьПараметр("П", Новый Граница(Р.МоментВремени(), ВидГраницы.Исключая));
	Р.Дата = ТекущаяДата();
	Р.Записать();
	Возврат 1;
КонецФункции
`;
  const { file, diagnostics } = parse("t.tsl", src + decls);
  check(file, { strict: false }, diagnostics);
  const errs = diagnostics.items.filter((x) => x.code === "E3031" || x.code === "E3033" || x.code === "W3105" || x.code === "W3101");
  assert.equal(errs.length, 0, errs.map((e) => `${e.code} ${e.message}`).join(" | "));
});

test("Для Каждого по выгруженной таблице значений — строка с колонками из запроса", () => {
  const qc = (t: string) => ({
    columns: [...t.matchAll(/(\p{L}+)\.(\p{L}+)\s+КАК\s+(\p{L}+)/gu)].map((m) => ({
      name: m[3]!,
      type: { kind: "primitive" as const, name: "Строка" as const },
    })),
  });
  const src = `Функция П()
	Запрос = Новый Запрос("ВЫБРАТЬ Т.Номенклатура КАК Номенклатура, Т.ГТД КАК ГТД ИЗ РегистрСведений.ОстаткиГТД КАК Т");
	ТЗ = Запрос.Выполнить().Выгрузить();
	Результат = Новый Соответствие<Строка, Массив<{ГТД: Строка}>>();
	Для Каждого Стр Из ТЗ Цикл
		Ключ: Строка = Стр.Номенклатура;
		Если Результат.Получить(Ключ) = Неопределено Тогда
			Результат.Вставить(Ключ, Новый Массив<{ГТД: Строка}>());
		КонецЕсли;
		Результат.Получить(Ключ).Добавить({ГТД: Стр.ГТД});
	КонецЦикла;
	Возврат 1;
КонецФункции`;
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false, queryColumns: qc } as never, diagnostics);
  assert.deepEqual(diagnostics.items.map((d) => d.code), []);
});

test("Соответствие.Получить(Ключ).Добавить(…) без generic — W3080 (Любой | Неопределено)", () => {
  const src = `Процедура П()
	Р = Новый Соответствие();
	Р.Получить("а").Добавить(1);
КонецПроцедуры`;
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false }, diagnostics);
  const codes = diagnostics.items.map((d) => d.code);
  assert.ok(codes.includes("W3080"), codes.join(","));
});

test("Соответствие<К, Массив<…>>: без guard — W3080 (может быть Неопределено)", () => {
  const src = `Процедура П(Ключ: Строка)
	Р = Новый Соответствие<Строка, Массив<{ГТД: Строка}>>();
	Р.Получить(Ключ).Добавить({ГТД: "x"});
КонецПроцедуры`;
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false }, diagnostics);
  const w = diagnostics.items.filter((d) => d.code === "W3080");
  assert.equal(w.length, 1, diagnostics.items.map((d) => `${d.code} ${d.message}`).join(" | "));
  assert.match(w[0]!.message, /Неопределено/);
});

test("guard `Если Получить(Ключ) = Неопределено Тогда Вставить(Ключ, …)` снимает W3080", () => {
  const src = `Процедура П(Ключ: Строка)
	Р = Новый Соответствие<Строка, Массив<{ГТД: Строка}>>();
	Если Р.Получить(Ключ) = Неопределено Тогда
		Р.Вставить(Ключ, Новый Массив<{ГТД: Строка}>());
	КонецЕсли;
	Р.Получить(Ключ).Добавить({ГТД: "x"});
КонецПроцедуры`;
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false }, diagnostics);
  assert.deepEqual(diagnostics.items.map((d) => d.code), []);
});

test("guard без Вставить — W3080 остаётся", () => {
  const src = `Процедура П(Ключ: Строка)
	Р = Новый Соответствие<Строка, Массив<{ГТД: Строка}>>();
	Если Р.Получить(Ключ) = Неопределено Тогда
		Сообщить("нет");
	КонецЕсли;
	Р.Получить(Ключ).Добавить({ГТД: "x"});
КонецПроцедуры`;
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false }, diagnostics);
  assert.ok(diagnostics.items.some((d) => d.code === "W3080"), diagnostics.items.map((d) => `${d.code} ${d.message}`).join(" | "));
});

test("guard с ранним выходом (`Если … = Неопределено Тогда Возврат`) сужает без Вставить", () => {
  const src = `Функция П(Ключ: Строка)
	Р = Новый Соответствие<Строка, Массив<{ГТД: Строка}>>();
	Если Р.Получить(Ключ) = Неопределено Тогда
		Возврат 0;
	КонецЕсли;
	Р.Получить(Ключ).Добавить({ГТД: "x"});
	Возврат 1;
КонецФункции`;
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false }, diagnostics);
  assert.deepEqual(diagnostics.items.map((d) => d.code), []);
});

test("повторное присваивание уточняет тип: Соответствие → Соответствие<K, V>", () => {
  const src = `Процедура П(Ключ: Строка)
	Результат = Новый Соответствие();
	Результат = Новый Соответствие<Строка, Массив<{ГТД: Строка}>>();
	Если Результат.Получить(Ключ) = Неопределено Тогда
		Результат.Вставить(Ключ, Новый Массив<{ГТД: Строка}>());
	КонецЕсли;
	Результат.Получить(Ключ).Добавить({ГТД: "x"});
КонецПроцедуры`;
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false }, diagnostics);
  assert.deepEqual(diagnostics.items.map((d) => d.code), []);
});

test("уточнение типа при переприсваивании: Массив → Массив<T>, пустая Структура → с полями", () => {
  const src = `Процедура П()
	М = Новый Массив;
	М = Новый Массив<Число>();
	М.Добавить(1);
	Ч: Число = М.Получить(0);
	С = Новый Структура;
	С = Новый Структура("А", 1);
	Х: Число = С.А;
КонецПроцедуры`;
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false }, diagnostics);
  assert.deepEqual(diagnostics.items.map((d) => d.code), []);
});

test("переприсваивание другого типа по-прежнему расширяет (union), не уточняет", () => {
  const src = `Процедура П()
	Х = Новый Массив;
	Х = "строка";
	Пло: Число = Х;
КонецПроцедуры`;
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false, compat: true }, diagnostics);
  assert.ok(diagnostics.items.some((d) => d.code === "W3000"), diagnostics.items.map((d) => `${d.code} ${d.message}`).join(" | "));
});
