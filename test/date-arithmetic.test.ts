import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { check } from "../src/checker/checker.js";

function run(src: string, opts: { strict?: boolean; compat?: boolean } = {}) {
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: opts.strict ?? true, compat: opts.compat ?? false, returnCheck: "off" }, diagnostics);
  return diagnostics;
}

function errors(src: string, opts: { strict?: boolean; compat?: boolean } = {}) {
  return run(src, opts).items.filter((d) => d.severity === "error").map((d) => `${d.code} ${d.message}`);
}

test("`Дата - Число` → Дата; `КонецДня(Дата - 86400)` — без ошибок", () => {
  const src = `Процедура П(ДатаПеремещенияИзПВЗ: Дата)
	Х = КонецДня(ДатаПеремещенияИзПВЗ - 86400);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("`Дата - Число` → Дата, `Дата + Число` → Дата, `Дата - Дата` → Число", () => {
  const src = `Процедура П(Д1: Дата, Д2: Дата, Ч: Число)
	А: Дата = Д1 - 86400;
	Б: Дата = Д1 + 86400;
	В: Число = Д1 - Д2;
	Г: Дата = Д1 - Ч;
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
});

test("`Дата - Дата` — Число: присваивание в Дата — ошибка", () => {
  const src = `Процедура П(Д1: Дата, Д2: Дата)
	Плохо: Дата = Д1 - Д2;
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => m.startsWith("E3000") && /Число/.test(m)), errors(src).join(" | "));
});

test("`Дата - Число` — Дата: присваивание в Число — ошибка", () => {
  const src = `Процедура П(Д: Дата)
	Плохо: Число = Д - 86400;
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => m.startsWith("E3000") && /Дата/.test(m)), errors(src).join(" | "));
});

test("`Число - Число` → Число (не Дата)", () => {
  const src = `Процедура П(Ч: Число)
	Плохо: Дата = Ч - 1;
КонецПроцедуры`;
  assert.ok(errors(src).some((m) => m.startsWith("E3000") && /Число/.test(m)), errors(src).join(" | "));
});
