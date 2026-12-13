import { test } from "node:test";
import assert from "node:assert/strict";
import { metadataAliases, resolveTypeForLsp } from "../src/lsp/infer-types.js";
import { typeToString } from "../src/types/types.js";

/** Минимальные декларации: справочник «Склады» с двумя реквизитами. */
const DECLS = [
  "Тип СкладыСсылка = Структура<{\n\tНаименование: Строка,\n\tКод: Строка\n}>;",
  "#1c СправочникСсылка.Склады = СкладыСсылка;",
].join("\n");

test("hover: тип ссылки подписан именем 1С, реквизиты доступны", () => {
  const aliases = metadataAliases([DECLS]);
  const type = resolveTypeForLsp({ kind: "NamedType", parts: ["СправочникСсылка", "Склады"], span: { file: "", start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: 1, offset: 0 } } }, aliases);
  assert.equal(typeToString(type), "СправочникСсылка.Склады");
  assert.equal(type.kind, "Struct");
  if (type.kind === "Struct") assert.deepEqual([...type.fields.keys()], ["наименование", "код"]);
});
