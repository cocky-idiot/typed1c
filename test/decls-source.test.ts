import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectDeclsSource, loadDeclsText } from "../src/lsp/decls.js";

/** XML-выгрузка конфигуратора: минимальный справочник. */
function xmlConfig(): string {
  const root = mkdtempSync(join(tmpdir(), "tsl-decls-xml-"));
  mkdirSync(join(root, "Catalogs", "Склады"), { recursive: true });
  writeFileSync(
    join(root, "Catalogs", "Склады.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses">
<Catalog uuid="1">
  <Properties>
    <Name>Склады</Name>
    <CodeLength>9</CodeLength>
    <DescriptionLength>50</DescriptionLength>
  </Properties>
  <ChildObjects/>
</Catalog>
</MetaDataObject>`,
    "utf8",
  );
  return root;
}

test("декларации из XML-выгрузки: справочник и стандартные реквизиты", () => {
  const dir = xmlConfig();
  const source = detectDeclsSource(dir);
  assert.equal(source?.kind, "xml");
  const text = loadDeclsText(source!);
  assert.ok(text);
  assert.match(text, /Тип СкладыСсылка = Структура<\{/);
  assert.match(text, /\tНаименование: Строка/);
  assert.match(text, /#1c СправочникСсылка\.Склады = СкладыСсылка;/);
  assert.match(text, /#1c Справочники\.Склады = СкладыМенеджер;/);
});

test("декларации из проекта EDT: имена справочников", () => {
  const root = mkdtempSync(join(tmpdir(), "tsl-decls-edt-"));
  mkdirSync(join(root, "src", "Catalogs", "Склады"), { recursive: true });
  writeFileSync(join(root, "src", "Catalogs", "Склады", "Склады.mdo"), "<object><Name>Склады</Name></object>", "utf8");
  const source = detectDeclsSource(root);
  assert.equal(source?.kind, "edt");
  const text = loadDeclsText(source!);
  assert.ok(text);
  assert.match(text, /#1c СправочникСсылка\.Склады/);
});

test("декларации из готового .tsl читаются как есть", () => {
  const file = join(mkdtempSync(join(tmpdir(), "tsl-decls-tsl-")), "decls.tsl");
  writeFileSync(file, "Тип А = Строка;\n", "utf8");
  const source = detectDeclsSource(file);
  assert.equal(source?.kind, "tsl");
  assert.equal(loadDeclsText(source!), "Тип А = Строка;\n");
});
