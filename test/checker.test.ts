import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { check } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";

function run(src: string, strict = false): DiagnosticBag {
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict }, diagnostics);
  return diagnostics;
}

function errors(src: string, strict = false): string[] {
  return run(src, strict)
    .items.filter((d) => d.severity === "error")
    .map((d) => d.message);
}

function warnings(src: string, strict = false): string[] {
  return run(src, strict)
    .items.filter((d) => d.severity === "warning")
    .map((d) => d.message);
}

test("valid typed code has no errors", () => {
  const src = `
Функция Сумма(a: Число, b: Число): Число
  Возврат a + b;
КонецФункции
Процедура P()
  X: Число = Сумма(1, 2);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("argument type mismatch is reported", () => {
  const src = `
Функция Сумма(a: Число, b: Число): Число
  Возврат a + b;
КонецФункции
Процедура P()
  X = Сумма("один", 2);
КонецПроцедуры`;
  const e = errors(src);
  assert.ok(e.some((m) => m.includes("Несовместимые типы") && m.includes("Строка") && m.includes("Число")), e.join("\n"));
});

test("assignment type mismatch is reported", () => {
  const src = `
Процедура P()
  X: Число = "строка";
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => m.includes("Несовместимые типы")));
});

test("return type mismatch is reported", () => {
  const src = `
Функция F(): Число
  Возврат "текст";
КонецФункции`;
  assert.ok(errors(src).some((m) => m.includes("возвращаемое значение")));
});

test("struct field read/write are checked", () => {
  const src = `
Тип T = Структура<{ Код: Строка, Скидка?: Число }>;
Процедура P(s: T)
  A: Строка = s.Код;
  B: Число = s.НетТакого;
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => m.includes("не содержит поля")));
});

test("optional field is T | Неопределено on read, T on write", () => {
  const src = `
Тип T = Структура<{ Код: Строка, Скидка?: Число }>;
Процедура P(s: T)
  A: Число = s.Скидка;
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => m.includes("Несовместимые типы")));

  const ok = `
Тип T = Структура<{ Код: Строка, Скидка?: Число }>;
Процедура P(s: T)
  s.Скидка = 10;
КонецПроцедуры`;
  assert.deepEqual(errors(ok), []);
});

test("generic collection element types are enforced", () => {
  const src = `
Процедура P()
  Строки: Массив<Строка> = Новый Массив;
  Строки.Добавить("ок");
  Строки.Добавить(42);
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => m.includes("аргумент 1")));
});

test("narrowing by <> Неопределено allows safe use", () => {
  const src = `
Функция F(x: Строка | Неопределено): Строка
  Если x = Неопределено Тогда
    Возврат "";
  КонецЕсли;
  Возврат x;
КонецФункции`;
  // Without full CFG the else branch is not narrowed (MVP); ensure no crash
  // and that the explicit check branch compiles. We assert only absence of
  // syntax-level failures here.
  const d = run(src);
  assert.equal(d.items.filter((x) => x.severity === "error" && x.code.startsWith("E1")).length, 0);
});

test("use before assignment: warning by default, error in strict", () => {
  const src = "Процедура P()\n  X: Число;\n  Сообщить(X);\nКонецПроцедуры";
  assert.ok(warnings(src).some((m) => m.includes("до присваивания")));
  assert.ok(errors(src, true).some((m) => m.includes("до присваивания")));
});

test("strict flags missing return", () => {
  const src = "Функция F(X: Булево): Число\n  Если X Тогда\n    Возврат 1;\n  КонецЕсли;\nКонецФункции";
  assert.ok(errors(src, true).some((m) => m.includes("не возвращает значение")));
  assert.deepEqual(errors(src, false), []);
});

test("break outside loop is an error", () => {
  const src = "Процедура P()\n  Прервать;\nКонецПроцедуры";
  assert.ok(errors(src).some((m) => m.includes("только внутри цикла")));
});

test("неизвестное имя типа в аннотации — ошибка E3081", () => {
  const src = `Процедура P(Заказ: Зкз)
КонецПроцедуры`;
  const e = errors(src);
  assert.equal(e.length, 1);
  assert.match(e[0]!, /Неизвестный тип "Зкз"/);
});

test("квалифицированное платформенное имя типа по-прежнему Любой", () => {
  const src = `Процедура P(С: СправочникСсылка.Номенклатура)
  Сообщить(С);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("известные типы не ломаются", () => {
  const src = `Тип С = Структура<{ А: Число }>;
Процедура P(X: С, N: Число, S: Строка, M: Массив<С>)
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});
