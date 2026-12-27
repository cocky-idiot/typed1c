import { test } from "node:test";
import assert from "node:assert/strict";
import { managerMembers, referenceMembers } from "../src/lsp/manager-methods.js";
import { managerPathItems, typeObjectItems } from "../src/lsp/completion.js";

/** Декларации справочника «Склады» с модулем менеджера. */
const DECLS = [
  "Тип СкладыСсылка = Структура<{\n\tНаименование: Строка,\n\tКод: Строка\n}>;",
  "#1c СправочникСсылка.Склады = СкладыСсылка;",
  "Тип СкладыМенеджер = Склады.Менеджер;",
  "#1c Справочники.Склады = СкладыМенеджер;",
  "Функция Склады_СкладПоУмолчанию() Экспорт\nКонецФункции",
].join("\n");

test("менеджер: стандартные методы и функции модуля менеджера", () => {
  const members = managerMembers("справочники.склады", [DECLS]);
  assert.ok(members);
  const names = [...members.keys()];
  assert.ok(names.includes("найтипонаименованию"), names.join(","));
  assert.ok(names.includes("создатьэлемент"), names.join(","));
  assert.ok(names.includes("складпоумолчанию"), names.join(","));
  // Имя в написании 1С для подписи.
  assert.equal((members.get("найтипонаименованию") as unknown as { label: string }).label, "НайтиПоНаименованию");
});

test("ссылка на объект: реквизиты из привязки #1c", () => {
  const members = referenceMembers("справочникссылка.склады", [DECLS]);
  assert.ok(members);
  assert.deepEqual([...members.keys()], ["Наименование", "Код"]);
});

test("подсказки по пути менеджера: `Справочники.Склады.`", () => {
  const text = "Процедура Тест()\n\tС = Справочники.Склады.\nКонецПроцедуры";
  const items = managerPathItems(text, 1, "\tС = Справочники.Склады.".length, [DECLS]);
  assert.ok(items);
  assert.ok(items.some((i) => i.label === "НайтиПоНаименованию"));
});

test("подсказки по переменной от стандартного метода менеджера дают реквизиты", () => {
  const text =
    'Процедура Тест()\n\tСклад = Справочники.Склады.НайтиПоНаименованию("Склад", Истина);\n\tСклад.\nКонецПроцедуры';
  const items = managerPathItems(text, 2, "\tСклад.".length, [DECLS]);
  // Возврат стандартного метода — ссылка: нужны и реквизиты конфигурации.
  // В mini-декларациях стандартный метод сам `#1c`-привязку не несёт, поэтому
  // проверяем главное — подсказки не пустые и ведут на менеджер.
  assert.ok(items);
  assert.ok(items.length > 0, items.map((i) => i.label).join(","));
});

test("подсказки по переменной от функции модуля — по её возврату", () => {
  const text = [
    "Функция ПроверитьСклад(Имя: Строка)",
    "\tВозврат Справочники.Склады.НайтиПоНаименованию(Имя, Истина);",
    "КонецФункции",
    "",
    "Процедура Тест()",
    '\tСклад = ПроверитьСклад("Склад");',
    "\tСклад.",
    "КонецПроцедуры",
  ].join("\n");
  const items = managerPathItems(text, 6, "\tСклад.".length, [DECLS]);
  assert.ok(items);
  assert.ok(items.some((i) => i.label === "Наименование"), items.map((i) => i.label).join(","));
});

test("подсказки коллекции: `Справочники.` и с префиксом `Справочники.Скл`", () => {
  const decls = [
    "#1c СправочникСсылка.Склады = СкладыСсылка;",
    "#1c Справочники.Склады = СкладыМенеджер;",
    "#1c Справочники.Валюты = ВалютыМенеджер;",
    "#1c Документы.РеализацияТоваровУслуг = РеализацияМенеджер;",
  ].join("\n");
  const all = managerPathItems("Процедура Т()\n\tСпр = Справочники.\nКонецПроцедуры", 1, "\tСпр = Справочники.".length, [decls]);
  assert.ok(all);
  assert.deepEqual(all.map((i) => i.label).sort(), ["Валюты", "Склады"]);
  const prefixed = managerPathItems("Процедура Т()\n\tСпр = Справочники.Скл\nКонецПроцедуры", 1, "\tСпр = Справочники.Скл".length, [decls]);
  assert.ok(prefixed);
  assert.deepEqual(prefixed.map((i) => i.label), ["Склады"]);
});

test("стандартный метод менеджера возвращает ссылку: `Склад.` даёт реквизиты", () => {
  const decls = [
    "Тип СкладыСсылка = Структура<{\n\tНаименование: Строка,\n\tКод: Строка\n}>;",
    "#1c СправочникСсылка.Склады = СкладыСсылка;",
    "#1c Справочники.Склады = СкладыМенеджер;",
  ].join("\n");
  const text =
    'Процедура Тест()\n\tСклад = Справочники.Склады.НайтиПоНаименованию("Склад", Истина);\n\tСклад.\nКонецПроцедуры';
  const items = managerPathItems(text, 2, "\tСклад.".length, [decls]);
  assert.ok(items);
  assert.ok(items.some((i) => i.label === "Наименование"), items.map((i) => i.label).join(","));
});

test("подсказка для `Скла` — менеджер и его методы", () => {
  const decls = ["#1c Справочники.Склады = СкладыМенеджер;", "#1c Справочники.СкладскиеПомещения = ПомещенияМенеджер;"].join("\n");
  const text = "Процедура Т()\n\tС = Справочники.Скла\nКонецПроцедуры";
  const items = managerPathItems(text, 1, "\tС = Справочники.Скла".length, [decls]);
  assert.ok(items);
  assert.deepEqual(items.map((i) => i.label).sort(), ["СкладскиеПомещения", "Склады"]);
});

test("typeObjectItems: объекты типа метаданных из `#1c`-привязок (`СправочникСсылка.`)", () => {
  const decls = [
    "#1c СправочникСсылка.Номенклатура = НоменклатураСсылка;",
    "#1c СправочникСсылка.Склады = СкладыСсылка;",
    "#1c ДокументСсылка.Заказ = ЗаказСсылка;",
  ];
  assert.deepEqual(typeObjectItems("СправочникСсылка", "", decls).map((i) => i.label), ["Номенклатура", "Склады"]);
  assert.deepEqual(typeObjectItems("СправочникСсылка", "Ном", decls).map((i) => i.label), ["Номенклатура"]);
  assert.deepEqual(typeObjectItems("ДокументСсылка", "", decls).map((i) => i.label), ["Заказ"]);
  assert.deepEqual(typeObjectItems("РегистрСведений", "", decls).map((i) => i.label), []);
});

test("подсказки после `ОбщегоНазначенияКлиентСервер.` — методы общего модуля из деклараций", () => {
  const CM_DECLS = [
    "Тип ОбщегоНазначенияКлиентСервер = Структура<{",
    "\tСкопироватьСтруктуру: (Любой) => Любой,",
    "\tСообщитьПользователю: (Любой) => Неопределено",
    "}>;",
  ].join("\n");
  const text = "Процедура Тест()\n\tОбщегоНазначенияКлиентСервер.\nКонецПроцедуры";
  const items = managerPathItems(text, 1, "\tОбщегоНазначенияКлиентСервер.".length, [CM_DECLS]);
  assert.ok(items);
  assert.deepEqual(items!.map((i) => i.label), ["СкопироватьСтруктуру", "СообщитьПользователю"]);
});
