import { test } from "node:test";
import assert from "node:assert/strict";
import { emit } from "../src/codegen/emitter.js";
import { parse } from "../src/parser/parser.js";

/**
 * Дословная строка в `emit` не должна «ловить» строки, продолжающиеся через
 * `|`: лексер склеивает их в один токен, эмиттер печатает исходник с `|`.
 */
test("многострочная строка с | остаётся одним литералом в выводе", () => {
  const src = [
    "Процедура П()",
    '\tТекст = "ВЫБРАТЬ"',
    '\t\t+ Символы.ПС + "|Ссылка КАК Заказ,"',
    '\t\t+ Символы.ПС + "|Номер КАК Номер";',
    '\tЗапрос = Новый Запрос(Текст);',
    "КонецПроцедуры",
  ].join("\n");
  const { file, diagnostics } = parse("t.tsl", src);
  assert.deepEqual(diagnostics.items, []);
  const out = emit(file).bsl;
  assert.match(out, /\|Ссылка КАК Заказ,/);
  assert.match(out, /\|Номер КАК Номер/);
});
