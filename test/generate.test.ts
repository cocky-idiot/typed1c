import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadObject,
  renderDeclarations,
  renderType,
  scanModule,
  type TypeSpec,
} from "../src/tooling/generate.js";
import { parse } from "../src/parser/parser.js";
import { check } from "../src/checker/checker.js";

const MODULE = `
#Область ПрограммныйИнтерфейс

Функция МенеджерПолучить(Тип, Код, ПараметрыДоступа) Экспорт
  Если ПараметрыДоступа.Отбор.Разрешен Тогда
    Возврат Код;
  КонецЕсли;
  Возврат Неопределено;
КонецФункции

Процедура МенеджерЗаписать(Знач Объект, Отказ) Экспорт

КонецПроцедуры

Процедура Локальная()

КонецПроцедуры
`;

test("scanModule finds exported routines only", () => {
  const r = scanModule(MODULE);
  assert.deepEqual(r.routines.map((x) => x.name), ["МенеджерПолучить", "МенеджерЗаписать"]);
  assert.equal(r.routines[0]!.isFunction, true);
  assert.equal(r.routines[1]!.isFunction, false);
});

test("scanModule extracts Знач and defaults", () => {
  const r = scanModule(`
Функция Ф(Знач А, Б = Неопределено) Экспорт
КонецФункции
`);
  const p = r.routines[0]!.params;
  assert.equal(p[0]!.byValue, true);
  assert.equal(p[1]!.byValue, false);
  assert.equal(p[1]!.defaultValue, "Неопределено");
});

test("scanModule finds parameter structure fields from .Свойство reads", () => {
  const r = scanModule(MODULE);
  assert.equal(r.parameterStructs.length, 1);
  const s = r.parameterStructs[0]!;
  assert.equal(s.name, "ПараметрыДоступа");
  assert.ok(s.fields.some((f) => f.name === "Отбор"));
});

test("renderType formats primitive, ref and union", () => {
  assert.equal(renderType({ kind: "primitive", type: "Строка" }), "Строка");
  assert.equal(renderType({ kind: "ref", ref: "Catalog.Номенклатура" }), "Catalog.Номенклатура");
  assert.equal(
    renderType({
      kind: "union",
      members: [
        { kind: "primitive", type: "Строка" },
        { kind: "primitive", type: "Неопределено" },
      ],
    }),
    "Строка | Неопределено",
  );
});

test("renderDeclarations emits aliases, routines and parameter structures", () => {
  const text = renderDeclarations([
    {
      name: "Номенклатура",
      kind: "Catalogs",
      synonyms: { ru: "Номенклатура", en: "Номенклатура" },
      attributes: [],
      tabularSections: [],
      managerModulePath: "ManagerModule.bsl",
      routines: scanModule(MODULE).routines,
      parameterStructs: scanModule(MODULE).parameterStructs,
    },
  ]);
  assert.match(text, /Тип НоменклатураМенеджер = Номенклатура\.Менеджер;/);
  assert.match(text, /Функция Номенклатура_МенеджерПолучить\(Тип, Код, ПараметрыДоступа\) Экспорт/);
  assert.match(text, /Процедура Номенклатура_МенеджерЗаписать\(Знач Объект, Отказ\) Экспорт/);
  assert.match(text, /Тип ПараметрыНоменклатураДоступа = Структура<\{/);
});

test("generated declarations parse and pass the type checker", () => {
  const text = renderDeclarations([
    {
      name: "Номенклатура",
      kind: "Catalogs",
      synonyms: { ru: "Номенклатура", en: "Номенклатура" },
      attributes: [
        { name: "Артикул", type: { kind: "primitive", type: "Строка" }, tabularParts: [] },
      ],
      tabularSections: [{ name: "ДополнительныеРеквизиты", attributes: [] }],
      managerModulePath: "ManagerModule.bsl",
      routines: scanModule(MODULE).routines,
      parameterStructs: scanModule(MODULE).parameterStructs,
    },
  ]);
  const parsed = parse("decl.tsl", text);
  assert.deepEqual(parsed.diagnostics.items, []);
  check(parsed.file, { strict: false }, parsed.diagnostics);
  assert.equal(parsed.diagnostics.errorCount, 0);
});

test("loadObject reads attributes and tabular sections from XML", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core">
<Catalog>
  <Properties>
    <Name>Тест</Name>
    <Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>Тестовый объект</v8:content></v8:item></Synonym>
  </Properties>
  <ChildObjects>
    <Attribute>
      <Properties>
        <Name>КодСтрокой</Name>
        <Type><v8:Type>xs:string</v8:Type></Type>
      </Properties>
    </Attribute>
    <Attribute>
      <Properties>
        <Name>Ссылка</Name>
        <Type><v8:Type>cfg:CatalogRef.Валюты</v8:Type></Type>
      </Properties>
    </Attribute>
    <TabularSection>
      <Properties><Name>Строки</Name></Properties>
      <ChildObjects>
        <Attribute><Properties><Name>Номенклатура</Name><Type><v8:Type>cfg:CatalogRef.Номенклатура</v8:Type></Type></Properties></Attribute>
        <Attribute><Properties><Name>Количество</Name><Type><v8:Type>xs:decimal</v8:Type></Type></Properties></Attribute>
      </ChildObjects>
    </TabularSection>
  </ChildObjects>
</Catalog>
</MetaDataObject>`;
  const dir = mkdtempSync(join(tmpdir(), "tsl-decl-"));
  mkdirSync(join(dir, "Catalogs", "Тест", "Ext"), { recursive: true });
  writeFileSync(join(dir, "Catalogs", "Тест.xml"), xml, "utf8");
  writeFileSync(
    join(dir, "Catalogs", "Тест", "Ext", "ManagerModule.bsl"),
    "Функция Получить() Экспорт\r\nВозврат 1;\r\nКонецФункции",
    "utf8",
  );

  const obj = loadObject(dir, "Catalogs", "Тест", join(dir, "Catalogs", "Тест.xml"));
  assert.ok(obj);
  assert.equal(obj!.name, "Тест");
  assert.equal(obj!.synonyms.ru, "Тестовый объект");
  assert.equal(obj!.attributes.length, 2);
  assert.equal(renderType(obj!.attributes[0]!.type), "Строка");
  assert.equal(renderType(obj!.attributes[1]!.type), "Catalog.Валюты");
  assert.equal(obj!.tabularSections.length, 1);
  assert.equal(obj!.tabularSections[0]!.name, "Строки");
  assert.equal(obj!.tabularSections[0]!.attributes.length, 2);
  assert.equal(renderType(obj!.tabularSections[0]!.attributes[1]!.type), "Число");
  assert.equal(obj!.routines.length, 1);
});

test("CommonModules: общий модуль → алиас-структура с методами", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core">
<CommonModule>
  <Properties>
    <Name>ОбщегоНазначенияКлиентСервер</Name>
    <Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>Общего назначения</v8:content></v8:item></Synonym>
  </Properties>
</CommonModule>
</MetaDataObject>`;
  const dir = mkdtempSync(join(tmpdir(), "tsl-cm-"));
  mkdirSync(join(dir, "CommonModules", "ОбщегоНазначенияКлиентСервер", "Ext"), { recursive: true });
  writeFileSync(join(dir, "CommonModules", "ОбщегоНазначенияКлиентСервер.xml"), xml, "utf8");
  writeFileSync(
    join(dir, "CommonModules", "ОбщегоНазначенияКлиентСервер", "Ext", "Module.bsl"),
    "Функция СкопироватьСтруктуру(СтруктураИсточник) Экспорт\r\nВозврат СтруктураИсточник;\r\nКонецФункции\r\nПроцедура СообщитьПользователю(Текст) Экспорт\r\nКонецПроцедуры\r\n",
    "utf8",
  );
  const obj = loadObject(
    dir,
    "CommonModules",
    "ОбщегоНазначенияКлиентСервер",
    join(dir, "CommonModules", "ОбщегоНазначенияКлиентСервер.xml"),
  );
  assert.ok(obj);
  assert.equal(obj!.name, "ОбщегоНазначенияКлиентСервер");
  assert.deepEqual(obj!.routines.map((r) => r.name), ["СкопироватьСтруктуру", "СообщитьПользователю"]);
  const decls = renderDeclarations([obj!]);
  assert.match(decls, /Тип ОбщегоНазначенияКлиентСервер = Структура<\{/);
  assert.match(decls, /СкопироватьСтруктуру: \(Любой\) => Любой/);
  assert.match(decls, /СообщитьПользователю: \(Любой\) => Неопределено/);
  // Декларации разбираются и вызов метода распознаётся.
  assert.equal(parse("t.tsl", decls).diagnostics.hasErrors, false);
  const call = `Процедура П(Настройки: Структура)
	Результат = ОбщегоНазначенияКлиентСервер.СкопироватьСтруктуру(Настройки);
КонецПроцедуры`;
  const { file, diagnostics } = parse("t.tsl", call);
  const declFile = parse("decls.tsl", decls).file;
  check(
    { kind: "SourceFile", file: "t.tsl", items: [...declFile.items, ...file.items], span: file.span } as never,
    { strict: true, compat: true, returnCheck: "off" },
    diagnostics,
  );
  assert.deepEqual(
    diagnostics.items.filter((d) => d.severity === "error").map((d) => d.message),
    [],
  );
});
