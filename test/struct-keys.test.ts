import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { Checker } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";
import { compile } from "../src/compile.js";
import { methodsFor } from "../src/checker/platform.js";
import { typeToString } from "../src/types/types.js";

function run(src: string, strict = false) {
  const { file, diagnostics: pd } = parse("t.tsl", src);
  assert.ok(!pd.hasErrors, "parse: " + JSON.stringify(pd.items.map((d) => d.message)));
  const diagnostics = new DiagnosticBag();
  new Checker(diagnostics, { strict, compat: !strict, returnCheck: "off" }).checkModule(file);
  return diagnostics.items;
}
const codes = (src: string, strict = false) => run(src, strict).map((d) => d.code);

test("Структура.Ключи(): Массив<Строка>", () => {
  assert.deepEqual(codes(`Процедура П(С: Структура)
	К: Массив<Строка> = С.Ключи();
КонецПроцедуры`), []);
  assert.ok(codes(`Процедура П(С: Структура)
	К: Массив<Число> = С.Ключи();
КонецПроцедуры`).includes("W3000"));
});

test("Соответствие.Ключи(): Массив<К>", () => {
  assert.deepEqual(codes(`Процедура П(С: Соответствие<Число, Строка>)
	К: Массив<Число> = С.Ключи();
КонецПроцедуры`), []);
  assert.ok(codes(`Процедура П(С: Соответствие<Число, Строка>)
	К: Массив<Строка> = С.Ключи();
КонецПроцедуры`).includes("W3000"));
});

test("Ключи() на литерале структуры — тип выводится", () => {
  assert.deepEqual(codes(`Процедура П()
	К: Массив<Строка> = { А: 1, Б: "x" }.Ключи();
КонецПроцедуры`), []);
});

test("Ключи(1) — арность W3050", () => {
  assert.ok(codes(`Процедура П(С: Структура)
	С.Ключи(1);
КонецПроцедуры`).includes("W3050"));
});

test("эмиттер: С.Ключи() → цикл с КЗ.Ключ (в присваивании, Возврате, аргументе)", () => {
  const r = compile(`Процедура П(С: Структура)
	К = С.Ключи();
	Сообщить(С.Ключи());
КонецПроцедуры

Функция Ф(С: Соответствие<Строка, Число>)
	Возврат С.Ключи();
КонецФункции`, { file: "t.tsl", compat: true });
  assert.equal(r.hasErrors, false, JSON.stringify(r.diagnostics.map((d) => d.message)));
  assert.match(r.bsl, /К = Новый Массив;/);
  assert.match(r.bsl, /Для Каждого _tsl_\d+ Из С Цикл/);
  assert.match(r.bsl, /К\.Добавить\(_tsl_\d+\.Ключ\);/);
  assert.match(r.bsl, /Сообщить\(_tsl_\d+\);/);
  assert.match(r.bsl, /Возврат _tsl_\d+;/);
});

test("methodsFor: ключи есть у Struct и Соответствие", () => {
  const s = { kind: "Struct", fields: new Map() } as const;
  assert.equal(typeToString(methodsFor(s as never).get("ключи")!.returnType), "Массив<Строка>");
  const m = { kind: "Generic", name: "Соответствие", args: [{ kind: "Primitive", name: "Число" }, { kind: "Primitive", name: "Строка" }] } as const;
  assert.equal(typeToString(methodsFor(m as never).get("ключи")!.returnType), "Массив<Число>");
});
