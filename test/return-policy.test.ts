import { test } from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/compile.js";

function diags(src: string, returnCheck?: "off" | "warn" | "error", strict = false) {
  return compile(src, { file: "t.tsl", strict, returnCheck }).diagnostics;
}

const NO_RETURN = `
Функция СуммаЗаказа(Числа: Массив<Число>)
  Результат = 0;
  Для Каждого Ч Из Числа Цикл
    Результат = Результат + Ч;
  КонецЦикла;
КонецФункции
Процедура P()
  Сумма = СуммаЗаказа(Новый Массив);
  Сумма = Сумма + 1;
КонецПроцедуры`;

const PARTIAL = `
Функция Частичная(X: Булево)
  Если X Тогда
    Возврат 1;
  КонецЕсли;
КонецФункции
Процедура P()
  B: Число = Частичная(Истина);
КонецПроцедуры`;

const FULL = `
Функция Полная(X: Булево)
  Если X Тогда
    Возврат 1;
  Иначе
    Возврат 2;
  КонецЕсли;
КонецФункции
Процедура P()
  A: Число = Полная(Истина);
КонецПроцедуры`;

test("default policy is warn for both cases of missing return", () => {
  const a = diags(NO_RETURN);
  assert.ok(a.some((d) => d.code === "W3010" && d.severity === "warning"));
  const b = diags(PARTIAL);
  assert.ok(b.some((d) => d.code === "W3011" && d.severity === "warning"));
});

test("return-check=off disables the policy", () => {
  assert.deepEqual(diags(NO_RETURN, "off").filter((d) => d.code.startsWith("W301") || d.code.startsWith("E301")), []);
});

test("return-check=error promotes to errors", () => {
  assert.ok(diags(NO_RETURN, "error").some((d) => d.code === "E3010"));
  assert.ok(diags(PARTIAL, "error").some((d) => d.code === "E3011"));
});

test("strict implies return-check=error", () => {
  assert.ok(diags(PARTIAL, undefined, true).some((d) => d.code === "E3011"));
});

test("exhaustive function is not reported", () => {
  const d = diags(FULL, "error");
  assert.deepEqual(d.filter((x) => x.code.startsWith("E301")), []);
  assert.deepEqual(d.filter((x) => x.code.startsWith("W301")), []);
});

test("procedures are never reported by the return policy", () => {
  const src = `
Процедура Работа(X: Булево)
  Если X Тогда
    Сообщить("x");
  КонецЕсли;
КонецПроцедуры`;
  const d = diags(src, "error");
  assert.deepEqual(d.filter((x) => x.code.startsWith("E301") || x.code.startsWith("W301")), []);
});
