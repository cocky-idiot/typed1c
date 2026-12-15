import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { Checker } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";

/** strict + compat одновременно (как запускает плагин с typedBsl.strict=true). */
function run(src: string, opts: { strict: boolean; compat: boolean }) {
  const { file } = parse("t.tsl", src);
  const diagnostics = new DiagnosticBag();
  new Checker(diagnostics, { ...opts, returnCheck: "off" }).checkModule(file);
  return diagnostics.items.map((d) => `${d.severity} ${d.code}`);
}

test("strict сильнее compat: несовпадение типов — E3000, а не W3000", () => {
  const src = `Процедура Тест()
	ХЗ = Новый Массив<Число>();
	ХЗ.Добавить("ввв");
КонецПроцедуры`;
  const both = run(src, { strict: true, compat: true });
  assert.ok(both.some((d) => d.endsWith(" E3000")), both.join(","));
  assert.ok(!both.some((d) => d.includes("W3000")), both.join(","));
  // без strict — мягко
  const soft = run(src, { strict: false, compat: true });
  assert.ok(soft.some((d) => d.includes("W3000")), soft.join(","));
  // strict без compat — то же E3000
  assert.ok(run(src, { strict: true, compat: false }).some((d) => d.endsWith(" E3000")));
});

test("strict+compat: W3104 → E3016 (неизвестный вызов/индекс/класс)", () => {
  const src = `Процедура Тест()
	Ч: Число = 1;
	Х = Ч[0];
	Ч();
КонецПроцедуры`;
  const both = run(src, { strict: true, compat: true });
  assert.ok(both.some((d) => d.endsWith(" E3015")), both.join(","));
  assert.ok(both.some((d) => d.endsWith(" E3016")), both.join(","));
});
