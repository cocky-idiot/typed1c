import { test } from "node:test";
import assert from "node:assert/strict";
import { renderDeclarations, type ObjectDecl } from "../src/tooling/generate.js";
import { parse } from "../src/parser/parser.js";
import { check } from "../src/checker/checker.js";
import { DiagnosticBag } from "../src/diagnostics.js";

function obj(name: string, routines: ObjectDecl["routines"] = []): ObjectDecl {
  return {
    name,
    kind: "Catalogs",
    synonyms: { ru: name, en: name },
    attributes: [],
    tabularSections: [],
    managerModulePath: null,
    routines,
    parameterStructs: [],
  };
}

const R = { name: "ОбщаяФункция", isFunction: true, params: [], returnType: null, export: true };

test("методы разных объектов получают префикс владельца", () => {
  const text = renderDeclarations([obj("А"), obj("Б")].map((o) => ({ ...o, routines: [R] })));
  assert.match(text, /Функция А_ОбщаяФункция\(\) Экспорт/);
  assert.match(text, /Функция Б_ОбщаяФункция\(\) Экспорт/);
});

test("декларации многих объектов без конфликтов имён проходят проверку", () => {
  const objects = Array.from({ length: 30 }, (_, i) => ({ ...obj(`Объект${i}`), routines: [R] }));
  const text = renderDeclarations(objects);
  const { file, diagnostics } = parse("decl.tsl", text);
  check(file, { strict: false }, diagnostics);
  assert.equal(diagnostics.errorCount, 0, diagnostics.items.map((d) => d.message).join(" | "));
});
