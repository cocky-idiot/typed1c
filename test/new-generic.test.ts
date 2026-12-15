import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { Checker } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";
import { compile } from "../src/compile.js";

function run(src: string) {
  const { file, diagnostics: pd } = parse("t.tsl", src);
  assert.ok(!pd.hasErrors, "parse errors: " + JSON.stringify(pd.items.map((d) => d.message)));
  const diagnostics = new DiagnosticBag();
  new Checker(diagnostics, { strict: false, compat: true, returnCheck: "off" }).checkModule(file);
  return diagnostics.items;
}
const codes = (src: string) => run(src).map((d) => d.code);

test("Новый Массив<Число>() парсится и имеет тип Массив<Число>", () => {
  const src = `Процедура Тест()
	М = Новый Массив<Число>();
	М.Добавить(1);
	М.Добавить("строка");
	КонецПроцедуры`;
  assert.ok(codes(src).some((c) => c === "W3000"), codes(src).join(","));
});

test("Новый Массив<Число>() элементы читаются как Число", () => {
  const src = `Процедура Тест()
	М = Новый Массив<Число>();
	Перв: Число = М[0];
КонецПроцедуры`;
  assert.deepEqual(codes(src), []);
});

test("Новый Соответствие<Строка, Число>() парсится и типизирует значения", () => {
  const src = `Процедура Тест()
	С = Новый Соответствие<Строка, Число>();
	С.Вставить("А", 1);
	Ч: Число = С["А"];
КонецПроцедуры`;
  assert.deepEqual(codes(src), []);
});

test("generic у Новый стирается в .bsl", () => {
  const r = compile(`Процедура Тест()
	М = Новый Массив<Число>();
КонецПроцедуры`, { file: "t.tsl", compat: true });
  assert.equal(r.hasErrors, false, JSON.stringify(r.diagnostics.map((d) => d.message)));
  assert.match(r.bsl, /Новый Массив\(\)/);
  assert.ok(!r.bsl.includes("<Число>"));
});

test("ХЗ.Вставить(\"Жопы\", Новый Массив<Число>()) — без ошибок, поле типизировано", () => {
  const src = `Функция ВернутьТипизированнуюСтуктуру()
	Результат = Новый Структура();
	Результат.Вставить("ЧислоЖоп", 3);
	Возврат Результат
КонецФункции

Процедура Тест()
	ХЗ = ВернутьТипизированнуюСтуктуру();
	ХЗ.Вставить("Жопы", Новый Массив<Число>());
	Ж: Массив<Число> = ХЗ.Жопы;
КонецПроцедуры`;
  assert.deepEqual(codes(src), []);
});
