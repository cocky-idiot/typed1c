import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { Checker } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";
import { compile } from "../src/compile.js";
import { typeToString } from "../src/types/types.js";

function run(src: string, strict = false) {
  const { file, diagnostics: pd } = parse("t.tsl", src);
  assert.ok(!pd.hasErrors, "parse: " + JSON.stringify(pd.items.map((d) => d.message)));
  const diagnostics = new DiagnosticBag();
  new Checker(diagnostics, { strict, compat: !strict, returnCheck: "off" }).checkModule(file);
  return diagnostics.items;
}
const codes = (src: string, strict = false) => run(src, strict).map((d) => d.code);

const FULL = `Процедура П()
	Жопы = {
		ЧислоЖоп: 3,
		РазмерЖоп: 22,
		Жопы: [1, 2, 3],
		Дополнительно: {
			Хирург: "Иванов",
			Операционная: 3
		}
	};
	А: Число = Жопы.ЧислоЖоп;
	Б: Массив<Число> = Жопы.Жопы;
	В: Строка = Жопы.Дополнительно.Хирург;
КонецПроцедуры`;

test("литерал структуры: рекурсивный вывод типов (вкл. вложенные)", () => {
  assert.deepEqual(codes(FULL), []);
  // Проверяем, что вложенное поле имеет точный тип Struct.
  const { file } = parse("t.tsl", FULL);
  const types: string[] = [];
  const bag = new DiagnosticBag();
  new Checker(bag, { strict: false, compat: true, returnCheck: "off", onType: (_s, t) => types.push(typeToString(t)) }).checkModule(file);
  const structType = types.find((t) => t.startsWith("Структура<{ ЧислоЖоп"));
  assert.ok(structType, types.join("\n"));
  assert.match(structType!, /Жопы: Массив<Число>/);
  assert.match(structType!, /Дополнительно: Структура<\{ Хирург: Строка, Операционная: Число \}>/);
});

test("опечатка в поле вложенной структуры — E3032", () => {
  assert.ok(
    codes(`Процедура П()
	Жопы = { Дополнительно: { Хирург: "И" } };
	Сообщить(Жопы.Дополнительно.НетТакого);
КонецПроцедуры`).includes("E3032"),
  );
});

test("литерал массива: [1,2,3] → Массив<Число>, [1,'x'] → Массив<Число | Строка>", () => {
  assert.deepEqual(codes(`Процедура П()
	М: Массив<Число> = [1, 2, 3];
КонецПроцедуры`), []);
  assert.ok(
    codes(`Процедура П()
	М: Массив<Число> = [1, "x"];
КонецПроцедуры`).includes("W3000"),
  );
});

test("проверка ключей: невалидный идентификатор / ключевое слово / дубль", () => {
  assert.ok(codes(`Процедура П()
	Х = { "1А": 1 };
КонецПроцедуры`).includes("E3041"));
  assert.ok(codes(`Процедура П()
	Х = { "А-Б": 1 };
КонецПроцедуры`).includes("E3041"));
  assert.ok(codes(`Процедура П()
	Х = { Если: 1 };
КонецПроцедуры`).includes("E3042"));
  assert.ok(codes(`Процедура П()
	Х = { А: 1, а: 2 };
КонецПроцедуры`).includes("W3043"));
});

test("проверка ключей в Новый Структура(\"…\") и .Вставить(\"…\")", () => {
  assert.ok(codes(`Процедура П()
	Х = Новый Структура("1А", 1);
КонецПроцедуры`).includes("E3041"));
  assert.ok(codes(`Процедура П(С: Структура)
	С.Вставить("Если", 1);
КонецПроцедуры`).includes("E3042"));
});

test("{…} в позиции типа = StructType (сокращённая форма Структура<{…}>)", () => {
  assert.deepEqual(codes(`Процедура П()
	Х: {А: Число} = {А: 1};
КонецПроцедуры`), []);
  assert.ok(codes(`Процедура П()
	Х: {А: Число} = {А: "стр"};
КонецПроцедуры`).includes("W3000"));
});

test("эмиттер: литерал структуры → Новый Структура + Вставить; вложенные — через временные", () => {
  const r = compile(FULL, { file: "t.tsl", compat: true });
  assert.equal(r.hasErrors, false, JSON.stringify(r.diagnostics.map((d) => d.message)));
  assert.match(r.bsl, /Жопы = Новый Структура;/);
  assert.match(r.bsl, /Жопы\.Вставить\("ЧислоЖоп", 3\);/);
  assert.match(r.bsl, /Жопы\.Вставить\("РазмерЖоп", 22\);/);
  assert.match(r.bsl, /Новый Массив;/);
  assert.match(r.bsl, /\.Добавить\(1\);/);
  assert.match(r.bsl, /Жопы\.Вставить\("Жопы", _tsl_\d+\);/);
  assert.match(r.bsl, /\.Вставить\("Хирург", "Иванов"\);/);
  assert.match(r.bsl, /Жопы\.Вставить\("Дополнительно", _tsl_\d+\);/);
  assert.ok(!r.bsl.includes("{") && !r.bsl.includes("[1"), "в .bsl не должно быть литералов");
});

test("эмиттер: {…} в выражении (Возврат, аргумент вызова) — временная переменная", () => {
  const r = compile(`Функция Ф()
	Возврат { А: [1], Б: { В: "x" } };
КонецФункции

Процедура П()
	Ф({ Х: 1 });
КонецПроцедуры`, { file: "t.tsl", compat: true });
  assert.equal(r.hasErrors, false, JSON.stringify(r.diagnostics.map((d) => d.message)));
  assert.match(r.bsl, /Возврат _tsl_\d+;/);
  assert.match(r.bsl, /Ф\(_tsl_\d+\);/);
});

test("пустые литералы: {} → Новый Структура; [] → Новый Массив", () => {
  const r = compile(`Процедура П()
	С = {};
	М = [];
КонецПроцедуры`, { file: "t.tsl", compat: true });
  assert.equal(r.hasErrors, false);
  assert.match(r.bsl, /С = Новый Структура;/);
  assert.match(r.bsl, /М = Новый Массив;/);
});
