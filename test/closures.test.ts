import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { check } from "../src/checker/checker.js";
import { emit } from "../src/codegen/emitter.js";
import { DiagnosticBag } from "../src/diagnostics.js";

function compile(src: string) {
  const { file, diagnostics } = parse("t.tsl", src);
  check(file, { strict: false, compat: true, returnCheck: "off" }, diagnostics);
  return { diagnostics, bsl: diagnostics.hasErrors ? "" : emit(file).bsl };
}

function errors(src: string): string[] {
  return compile(src).diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message);
}

test("замыкание на Соответствие в Отфильтровать: контекст-объект", () => {
  const src = `Функция ПолучитьНоменклатуруПоАртикулам(МассивАртикулов: Массив<Строка>): Соответствие<Строка, СправочникСсылка.Номенклатура>
	Возврат Новый Соответствие<Строка, СправочникСсылка.Номенклатура>();
КонецФункции

Функция ХЗ(МассивАртикулов: Массив<Строка>)
	ЕстьВБазе = ПолучитьНоменклатуруПоАртикулам(МассивАртикулов);
	Возврат МассивАртикулов.Отфильтровать((артикул) => ЕстьВБазе.Получить(артикул) <> Неопределено);
КонецФункции`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /ЕстьВБазе\.Получить/);
  assert.match(bsl, /Если __ХЗ_Лямбда\(_tsl_\d+, Новый Структура\("ЕстьВБазе", ЕстьВБазе\)\) Тогда/);
  assert.match(bsl, /Функция __ХЗ_Лямбда\(артикул, __Контекст\)/);
  assert.match(bsl, /Возврат __Контекст\.ЕстьВБазе\.Получить\(артикул\) <> Неопределено;/);
});

test("замыкание в блочной лямбде: блок вынесен с __Контекст", () => {
  const src = `Процедура P(Ч: Массив<Число>)
	Порог = 10;
	Кв = Ч.Отобразить((x) => {
		Возврат x + Порог;
	});
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /__P_Лямбда\(_tsl_\d+, Новый Структура\("Порог", Порог\)\)/);
  assert.match(bsl, /Функция __P_Лямбда\(x, __Контекст\)/);
  assert.match(bsl, /Возврат x \+ __Контекст\.Порог;/);
});

test("несколько захваченных переменных — одна строка ключей", () => {
  const src = `Процедура P(Ч: Массив<Число>, К: Число, Порог: Число)
	Р = Ч.Отобразить((x) => x + К * Порог);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /Новый Структура\("К, Порог", К, Порог\)/);
  assert.match(bsl, /Функция __P_Лямбда\(x, __Контекст\)/);
  assert.match(bsl, /Возврат x \+ __Контекст\.К \* __Контекст\.Порог;/);
});

test("присваивание внешней переменной внутри лямбды — запись в контекст, не локальная", () => {
  const src = `Процедура P(Ч: Массив<Число>, Порог: Число)
	Порог = 5;
	Р = Ч.Отобразить((x) => {
		Порог = Порог + 1;
		Возврат x + Порог;
	});
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /__Контекст\.Порог = __Контекст\.Порог \+ 1;/);
  assert.match(bsl, /Возврат x \+ __Контекст\.Порог;/);
});

test("локальная переменная тела лямбды не становится захватом", () => {
  const src = `Процедура P(Ч: Массив<Число>)
	Р = Ч.Отобразить((x) => {
		В = x * 2;
		Возврат В;
	});
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /Функция __P_Лямбда\(x\)/);
  assert.doesNotMatch(bsl, /Новый Структура/);
  assert.match(bsl, /В = x \* 2;/);
});

test("вложенная функция с захватом: вызов в Свернуть с контекстом", () => {
  const src = `Процедура P(Ч: Массив<Число>, К: Число)
	Функция Плюс(Акк: Число, x: Число): Число
		Возврат Акк + x * К;
	КонецФункции
	Р = Ч.Свернуть(Плюс, 0);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /Р = __P_Плюс\(Р, _tsl_\d+, Новый Структура\("К", К\)\);/);
  assert.match(bsl, /Функция __P_Плюс\(Акк, x, __Контекст\)/);
  assert.match(bsl, /Возврат Акк \+ x \* __Контекст\.К;/);
});

test("вложенная функция с захватом: обычный вызов с контекстом", () => {
  const src = `Процедура P(К: Число)
	Функция Плюс(x: Число): Число
		Возврат x + К;
	КонецФункции
	Р = Плюс(1);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /Р = __P_Плюс\(1, Новый Структура\("К", К\)\);/);
});

test("вложенная функция БЕЗ захвата — без контекста (как раньше)", () => {
  const src = `Процедура P()
	Функция Удвоить(x: Число): Число
		Возврат x * 2;
	КонецФункции
	Р = Удвоить(3);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /Р = __P_Удвоить\(3\);/);
  assert.match(bsl, /Функция __P_Удвоить\(x\)/);
  assert.doesNotMatch(bsl, /Новый Структура/);
});

test("захват в лямбде внутри вынесенной вложенной функции", () => {
  const src = `Функция Внеш(Ч: Массив<Число>, К: Число): Массив<Число>
	Функция Внутр(М: Массив<Число>): Массив<Число>
		Возврат М.Отобразить((x) => x + К);
	КонецФункции
	Возврат Внутр(Ч);
КонецФункции`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /Новый Структура\("К", К\)/);
  assert.match(bsl, /__Контекст\.К/);
});

test("Сортировать с захватом: компаратор вынесен с контекстом", () => {
  const src = `Процедура P(Ч: Массив<Число>, К: Число)
	Ш = Ч.Сортировать((a, b) => a - b + К);
КонецПроцедуры`;
  assert.deepEqual(errors(src), []);
  const bsl = compile(src).bsl;
  assert.match(bsl, /__P_Лямбда\([^,]+, [^,]+, Новый Структура\("К", К\)\)/);
  assert.match(bsl, /Функция __P_Лямбда\(a, b, __Контекст\)/);
  assert.match(bsl, /Возврат a - b \+ __Контекст\.К;/);
});
