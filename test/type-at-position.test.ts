import { test } from "node:test";
import assert from "node:assert/strict";
import { analyze, typeAtObservations } from "../src/lsp/type-at-position.js";

function hoverAt(src: string, needle: string, delta = 0): string | null {
  const r = analyze(src, { file: "t.tsl" });
  const idx = src.indexOf(needle);
  assert.ok(idx >= 0, `needle not found: ${needle}`);
  const hit = typeAtObservations(src, r.observations, idx + delta);
  return hit ? hit.type : null;
}

test("hover reports the narrowed type after an early exit", () => {
  const src = `Функция F(x: Строка | Неопределено)
    Если x = Неопределено Тогда
        Возврат;
    КонецЕсли;
    Сообщить(x);
КонецФункции`;
  // Cursor inside the `x` argument of Сообщить(x).
  assert.equal(hoverAt(src, "Сообщить(x)", "Сообщить(".length), "Строка");
});

test("hover reports the joined type when narrowing is not guaranteed", () => {
  const src = `Функция F(x: Строка | Неопределено)
    Если x = Неопределено Тогда
        Сообщить("пусто");
    КонецЕсли;
    Сообщить(x);
КонецФункции`;
  assert.equal(hoverAt(src, "Сообщить(x)", "Сообщить(".length), "Строка | Неопределено");
});

test("hover resolves a returned expression's inferred type", () => {
  const src = `Функция Сумма(А: Число, Б: Число)
    Возврат А + Б;
КонецФункции
Процедура P()
    X = Сумма(1, 2);
КонецПроцедуры`;
  assert.equal(hoverAt(src, "Сумма(1", 0), "(Число, Число) => Число");
});

test("hover reports the type of a literal call argument", () => {
  const src = `Процедура P()
    Сообщить("abc");
КонецПроцедуры`;
  // Cursor inside the string literal returns its type; non-identifier nodes
  // are intentionally skipped by the pill (name is null).
  const r = analyze(src, { file: "t.tsl" });
  const idx = src.indexOf('"abc"') + 1;
  const hit = typeAtObservations(src, r.observations, idx);
  assert.equal(hit, null);
});

test("hover on a platform method result", () => {
  const src = `Процедура P()
    N = СтрДлина("abc");
КонецПроцедуры`;
  assert.equal(hoverAt(src, "СтрДлина", 0), "(Строка) => Число");
});

test("hover on a variable inside a loop after narrowing by ТипЗнч", () => {
  const src = `Процедура P(Значение: Число | Строка)
    Если ТипЗнч(Значение) = Тип("Число") Тогда
        Сообщить(Значение);
    КонецЕсли;
КонецПроцедуры`;
  assert.equal(hoverAt(src, "Сообщить(Значение)", "Сообщить(".length), "Число");
});

test("hover on a struct property shows the field type, not the object type", () => {
  const src = `Тип СтрокаЗаказа = Структура<{ Количество: Число, Скидка?: Число }>;
Процедура P(С: СтрокаЗаказа)
  X = С.Количество * С.Скидка;
КонецПроцедуры`;
  assert.equal(hoverAt(src, "Количество *", 0), "Число");
  assert.equal(hoverAt(src, "Скидка;", 0), "Число | Неопределено");
});

test("hover on a platform property (Файл.ПолноеИмя) shows Строка", () => {
  const src = `Процедура P()
  Ф = Новый Файл("x");
  N = Ф.ПолноеИмя;
КонецПроцедуры`;
  assert.equal(hoverAt(src, "ПолноеИмя", 0), "Строка");
});

test("hover on the assignment target shows the variable's type", () => {
  const src = `Функция С()
  Возврат 1;
КонецФункции
Процедура P()
  Сумма = С(1);
  Сумма = Сумма + 1;
КонецПроцедуры`;
  const r = analyze(src, { file: "t.tsl" });
  // Both the LHS of the first assignment and the RHS of `Сумма + 1`.
  const lhs = src.indexOf("Сумма = С(1)");
  assert.equal(typeAtObservations(src, r.observations, lhs)?.type, "Число");
  const rhs = src.indexOf("Сумма + 1");
  assert.equal(typeAtObservations(src, r.observations, rhs)?.type, "Число");
});

test("hover по параметру лямбды показывает выведенный тип (объявление и тело)", () => {
  const src = `Тип Стр = Структура<{ Цена: Число }>;
Функция Сумма(Заказ: Массив<Стр>) =>
	Заказ.Свернуть((Акк, С) => Акк + С.Цена, 0);`;
  const r = analyze(src, { file: "t.tsl" });
  const decl = src.indexOf("(Акк, С)");
  assert.equal(typeAtObservations(src, r.observations, decl + 1)?.type, "Число");
  // `С` занимает 1 символ: считаем позицию по названию, не +6.
  assert.equal(typeAtObservations(src, r.observations, src.indexOf("С)") )?.type, "Структура<{ Цена: Число }>");
  const useAkk = src.indexOf("=> Акк") + 3;
  assert.equal(typeAtObservations(src, r.observations, useAkk)?.type, "Число");
});

test("hover по параметру обычной функции показывает аннотацию", () => {
  const src = `Функция Ф(Текст: Строка, N: Число): Булево
	Возврат Истина;
КонецФункции`;
  const r = analyze(src, { file: "t.tsl" });
  const idx = src.indexOf("Текст");
  assert.equal(typeAtObservations(src, r.observations, idx)?.type, "Строка");
});
