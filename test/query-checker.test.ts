import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { check } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";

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
