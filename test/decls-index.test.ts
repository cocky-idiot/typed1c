import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";
import { DeclsIndex } from "../src/lsp/decls-index.js";
import { managerMembers, referenceMembers } from "../src/lsp/manager-methods.js";
import { managerPathItems } from "../src/lsp/completion.js";
import { compactDecls, restoreDecls } from "../src/lsp/decls-format.js";

const DECLS = `
Тип СкладыСсылка = Структура<{ Наименование: Строка, Код: Строка }>;
#1c СправочникСсылка.Склады = СкладыСсылка;
#1c Справочники.Склады = СкладыМенеджер;
Тип ОбщегоНазначенияКлиентСервер = Структура<{
	СкопироватьСтруктуру: (Любой) => Любой,
	СообщитьПользователю: (Любой) => Неопределено
}>;
Функция Склады_СкладПоУмолчанию() Экспорт
КонецФункции
`;

function declFile(text = DECLS) {
  return parse("<decls>", text).file;
}

test("DeclsIndex: индекс по разобранным файлам (алиасы, структуры, привязки, функции)", () => {
  const idx = new DeclsIndex([declFile()]);
  assert.ok(idx.structs.get("складыссылка"));
  assert.ok(idx.structs.get("общегоназначенияклиентсервер"));
  assert.equal(idx.platformMaps.get("справочникссылка.склады"), "СкладыСсылка");
  assert.equal(idx.platformNames.get("справочники.склады"), "Справочники.Склады");
  assert.deepEqual(
    idx.functions.map((f) => f.name),
    ["Склады_СкладПоУмолчанию"],
  );
});

test("managerMembers / referenceMembers читают DeclsIndex (методы модуля менеджера + реквизиты)", () => {
  const idx = new DeclsIndex([declFile()]);
  const members = managerMembers("справочники.склады", idx);
  assert.ok(members);
  assert.ok(members!.has("складпоумолчанию"), [...members!.keys()].join(","));
  const ref = referenceMembers("справочникссылка.склады", idx);
  assert.ok(ref);
  assert.ok(ref!.has("Наименование"));
});

test("managerPathItems на DeclsIndex: менеджер и общий модуль", () => {
  const idx = new DeclsIndex([declFile()]);
  const t1 = "Процедура П()\n\tСправочники.Склады.";
  const items1 = managerPathItems(t1, 1, t1.split("\n")[1]!.length, idx);
  assert.ok(items1!.some((i) => i.label === "СкладПоУмолчанию"), JSON.stringify(items1?.slice(0, 5)));

  const t2 = "Процедура П()\n\tОбщегоНазначенияКлиентСервер.";
  const items2 = managerPathItems(t2, 1, t2.split("\n")[1]!.length, idx);
  assert.deepEqual(items2!.map((i) => i.label), ["СкопироватьСтруктуру", "СообщитьПользователю"]);
});

test("компактный кеш деклараций сохраняет функции модулей", () => {
  const compact = compactDecls(declFile());
  const restored = restoreDecls(compact);
  const fns = restored.items.filter((i) => i.kind === "FunctionDecl").map((i) => i.name);
  assert.deepEqual(fns, ["Склады_СкладПоУмолчанию"]);
  // Из восстановленного кеша managerMembers тоже видит метод модуля менеджера.
  const idx = new DeclsIndex([restored]);
  assert.ok(managerMembers("справочники.склады", idx)!.has("складпоумолчанию"));
});
