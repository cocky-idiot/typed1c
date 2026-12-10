import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { check } from "../src/checker/checker.js";
import { emit } from "../src/codegen/emitter.js";
import { DiagnosticBag } from "../src/diagnostics.js";

function run(src: string): DiagnosticBag {
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false }, diagnostics);
  return diagnostics;
}

function errors(src: string): string[] {
  return run(src)
    .items.filter((d) => d.severity === "error")
    .map((d) => d.message);
}

const HEADER = "Тип Стр = Структура<{ Скидка?: Число }>;\n";

test("?? снимает Неопределено и даёт Число", () => {
  const src = HEADER + "Процедура P(С: Стр)\n\tА: Число = С.Скидка ?? 0;\nКонецПроцедуры";
  assert.deepEqual(errors(src), []);
});

test("без ?? опциональное поле остаётся Число | Неопределено", () => {
  const src = HEADER + "Процедура P(С: Стр)\n\tА: Число = С.Скидка;\nКонецПроцедуры";
  assert.ok(errors(src).some((m) => m.includes("Число | Неопределено")));
});

test("?? понижается в ?(A = Неопределено, B, A)", () => {
  const src = "Процедура P(X: Число | Неопределено)\n\tА = X ?? 0;\nКонецПроцедуры";
  const { file } = parse("t.tsl", src);
  assert.match(emit(file).bsl, /А = \?\(X = Неопределено, 0, X\);/);
});

test("?? левоассоциативен", () => {
  const src = "Процедура P(X: Число | Неопределено, Y: Число | Неопределено)\n\tА = X ?? Y ?? 5;\nКонецПроцедуры";
  const { file } = parse("t.tsl", src);
  const expr = "?(X = Неопределено, Y, X)";
  assert.equal(emit(file).bsl, `Процедура P(X, Y)\n\tА = ?(${expr} = Неопределено, 5, ${expr});\nКонецПроцедуры\n`);
});

test("?? на числах и строках", () => {
  const src = `Тип С = Структура<{ Имя?: Строка, Ц: Число | Неопределено }>;
Процедура P(С: С)
	А: Строка = С.Имя ?? "—";
	Б: Число = С.Ц ?? 0;
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("?? не маскирует реальное несовпадение типов", () => {
  const src = HEADER + "Процедура P(С: Стр)\n\tА: Число = С.Скидка ?? \"нет\";\nКонецПроцедуры";
  assert.ok(errors(src).length > 0);
});
