import { test } from "node:test";
import assert from "node:assert/strict";
import { TypedBslServer, identifierAt, positionToOffset } from "../src/lsp/server.js";
import { frameMessage, type Connection, type IncomingMessage, type JsonRpcNotification, type JsonRpcResponse } from "../src/lsp/connection.js";

class FakeConnection implements Connection {
  sent: (JsonRpcResponse | JsonRpcNotification)[] = [];
  private handler: ((msg: IncomingMessage) => void) | null = null;

  send(msg: JsonRpcResponse | JsonRpcNotification): void {
    this.sent.push(msg);
  }
  onMessage(handler: (msg: IncomingMessage) => void): void {
    this.handler = handler;
  }
  onClose(): void {}
  listen(): void {}

  request(method: string, params: unknown): void {
    this.handler?.({ jsonrpc: "2.0", id: this.sent.length + 1, method, params });
  }

  notify(method: string, params: unknown): void {
    this.handler?.({ jsonrpc: "2.0", method, params });
  }

  lastDiagnostics(): { uri: string; diagnostics: { message: string; code: string }[] } | null {
    for (let i = this.sent.length - 1; i >= 0; i--) {
      const m = this.sent[i]!;
      if ("method" in m && m.method === "textDocument/publishDiagnostics") {
        return m.params as { uri: string; diagnostics: { message: string; code: string }[] };
      }
    }
    return null;
  }
}

function setup(strict = false) {
  const conn = new FakeConnection();
  const server = new TypedBslServer(conn, { strict });
  server.listen();
  conn.request("initialize", { processId: null, rootUri: null, capabilities: {} });
  conn.notify("initialized", {});
  return { conn };
}

const URI = "file:///tmp/test.tsl";

test("initialize advertises capabilities", () => {
  const { conn } = setup();
  const init = conn.sent[0] as JsonRpcResponse;
  const result = init.result as { capabilities: Record<string, unknown> };
  assert.equal(result.capabilities.hoverProvider, true);
  assert.equal(result.capabilities.definitionProvider, true);
});

test("opening a document publishes syntax/type diagnostics", () => {
  const { conn } = setup();
  conn.notify("textDocument/didOpen", {
    textDocument: {
      uri: URI,
      version: 1,
      text: 'Процедура P()\n  X: Число = "строка";\nКонецПроцедуры',
    },
  });
  const d = conn.lastDiagnostics();
  assert.ok(d);
  assert.equal(d!.uri, URI);
  assert.ok(d!.diagnostics.some((x) => x.code === "E3000"));
});

test("valid document publishes empty diagnostics", () => {
  const { conn } = setup();
  conn.notify("textDocument/didOpen", {
    textDocument: { uri: URI, version: 1, text: "Процедура P()\n  X: Число = 1;\nКонецПроцедуры" },
  });
  const d = conn.lastDiagnostics();
  assert.ok(d);
  assert.deepEqual(d!.diagnostics, []);
});

test("changing a document re-publishes diagnostics", () => {
  const { conn } = setup();
  conn.notify("textDocument/didOpen", {
    textDocument: { uri: URI, version: 1, text: "Процедура P()\n  X: Число = 1;\nКонецПроцедуры" },
  });
  assert.deepEqual(conn.lastDiagnostics()!.diagnostics, []);
  conn.notify("textDocument/didChange", {
    textDocument: { uri: URI, version: 2 },
    contentChanges: [{ text: 'Процедура P()\n  X: Число = "x";\nКонецПроцедуры' }],
  });
  assert.ok(conn.lastDiagnostics()!.diagnostics.some((x) => x.code === "E3000"));
});

test("hover reports the declared type of a variable", () => {
  const { conn } = setup();
  const text = "Процедура P()\n  Сумма: Число = 1;\n  Сообщить(Сумма);\nКонецПроцедуры";
  conn.notify("textDocument/didOpen", { textDocument: { uri: URI, version: 1, text } });
  // Cursor on `Сумма` inside `Сообщить(Сумма)`.
  const line = text.split("\n")[2]!;
  const character = line.indexOf("Сумма") + 2;
  conn.request("textDocument/hover", { textDocument: { uri: URI }, position: { line: 2, character } });
  const hover = conn.sent[conn.sent.length - 1] as JsonRpcResponse;
  assert.ok(hover.result, "hover should return a result");
  const contents = (hover.result as { contents: { value: string } }).contents.value;
  assert.match(contents, /Сумма.*Число/);
});

test("definition jumps to the variable declaration", () => {
  const { conn } = setup();
  const text = "Процедура P()\n  Сумма: Число = 1;\n  Сообщить(Сумма);\nКонецПроцедуры";
  conn.notify("textDocument/didOpen", { textDocument: { uri: URI, version: 1, text } });
  const line = text.split("\n")[2]!;
  const character = line.indexOf("Сумма");
  conn.request("textDocument/definition", { textDocument: { uri: URI }, position: { line: 2, character } });
  const def = conn.sent[conn.sent.length - 1] as JsonRpcResponse;
  assert.ok(def.result);
  const range = (def.result as { range: { start: { line: number } } }).range;
  assert.equal(range.start.line, 1);
});

test("unknown method returns a JSON-RPC error", () => {
  const { conn } = setup();
  conn.request("textDocument/unknown", {});
  const err = conn.sent[conn.sent.length - 1] as JsonRpcResponse;
  assert.ok(err.error);
  assert.equal(err.error!.code, -32601);
});

test("position/offset helpers agree", () => {
  const text = "ab\ncd";
  assert.equal(positionToOffset(text, { line: 1, character: 1 }), 4);
  assert.equal(identifierAt(text, 1), "ab");
  assert.equal(identifierAt("Объект.Свойство", 8), "Свойство");
});

test("frameMessage uses Content-Length header", () => {
  const framed = frameMessage({ jsonrpc: "2.0", method: "x", params: {} });
  assert.match(framed, /^Content-Length: \d+\r\n\r\n/);
});

// ===== типы литеральных запросов (с --decls) =====

const QUERY_MODEL = {
  tableColumns: (t: string) =>
    t.toLowerCase() === "справочник.номенклатура"
      ? new Map([
          ["Артикул", { kind: "primitive" as const, name: "Строка" as const }],
          ["Вес", { kind: "primitive" as const, name: "Число" as const }],
        ])
      : null,
  refColumns: () => null,
};

function setupWithQueries() {
  const conn = new FakeConnection();
  const server = new TypedBslServer(conn, {
    strict: false,
    queryColumns: (text) => {
      // Минимальный разбор: `ВЫБРАТЬ Н.Артикул КАК Артикул` по модели.
      // `ВЫБРАТЬ Н.Артикул КАК Артикул` (Кириллица — не `\w`).
      const columns = [...text.matchAll(/(\p{L}+)\.(\p{L}+)\s+КАК\s+(\p{L}+)/gu)].map((m) => {
        const field = (m[2] ?? "").toLowerCase();
        const type =
          QUERY_MODEL.tableColumns("Справочник.Номенклатура")?.get(field === "артикул" ? "Артикул" : "Вес") ??
          { kind: "dynamic" as const };
        return { name: m[3]!, type };
      });
      return { columns };
    },
  });
  server.listen();
  conn.request("initialize", { processId: null, rootUri: null, capabilities: {} });
  conn.notify("initialized", {});
  return { conn };
}

const QUERY_TEXT = `Тип К = Структура<{ Артикул: Строка }>;

Процедура P()
	Запрос = Новый Запрос;
	Запрос.Текст = "ВЫБРАТЬ Н.Артикул КАК Артикул ИЗ Справочник.Номенклатура КАК Н";
	Выборка = Запрос.Выполнить().Выбрать();
	Пока Выборка.Следующий() Цикл
		А: Строка = Выборка.Артикул;
	КонецЦикла;
КонецПроцедуры`;

test("hover по полю выборки показывает тип колонки из текста запроса", () => {
  const { conn } = setupWithQueries();
  conn.notify("textDocument/didOpen", { textDocument: { uri: URI, version: 1, text: QUERY_TEXT } });
  const line = QUERY_TEXT.split("\n")[7]!;
  const character = line.indexOf("Артикул") + 2;
  conn.request("textDocument/hover", { textDocument: { uri: URI }, position: { line: 7, character } });
  const hover = conn.sent[conn.sent.length - 1] as JsonRpcResponse;
  assert.ok(hover.result, "hover должен вернуть тип поля выборки");
  const value = (hover.result as { contents: { value: string } }).contents.value;
  assert.match(value, /Артикул.*Строка/);
});

test("code action предлагает декларации типов запросов", () => {
  const { conn } = setupWithQueries();
  conn.notify("textDocument/didOpen", { textDocument: { uri: URI, version: 1, text: QUERY_TEXT } });
  conn.request("textDocument/codeAction", {
    textDocument: { uri: URI },
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    context: { diagnostics: [] },
  });
  const res = conn.sent[conn.sent.length - 1] as JsonRpcResponse;
  assert.ok(Array.isArray(res.result));
  const actions = res.result as { title: string; edit: { changes: Record<string, { newText: string }[]> } }[];
  assert.equal(actions.length, 1, JSON.stringify(actions));
  assert.match(actions[0]!.title, /типы запросов/);
  const newText = actions[0]!.edit.changes[URI]![0]!.newText;
  assert.match(newText, /Тип ТекстЗапроса_test_\d+ = ТекстЗапроса<Структура<\{/);
  assert.match(newText, /#1c ТекстЗапроса_test_\d+ = ТекстЗапроса_test_\d+;/);
  assert.match(newText, /Артикул: Строка/);
});

test("без --decls code action не предлагается", () => {
  const { conn } = setup();
  conn.notify("textDocument/didOpen", { textDocument: { uri: URI, version: 1, text: QUERY_TEXT } });
  conn.request("textDocument/codeAction", {
    textDocument: { uri: URI },
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    context: { diagnostics: [] },
  });
  const res = conn.sent[conn.sent.length - 1] as JsonRpcResponse;
  assert.deepEqual(res.result, []);
});

// ===== комплит по колонкам ТаблицаЗначений =====

test("completion: НовСтрока. подсказывает колонки из Колонки.Добавить", () => {
  const { conn } = setup();
  const text = [
    "Процедура П()",
    "\tТабЗнКоманды = Новый ТаблицаЗначений;",
    '\tТабЗнКоманды.Колонки.Добавить("Идентификатор");',
    '\tТабЗнКоманды.Колонки.Добавить("Использование");',
    '\tТабЗнКоманды.Колонки.Добавить("Представление");',
    "\tНовСтрока = ТабЗнКоманды.Добавить();",
    "\tНовСтрока.",
    "КонецПроцедуры",
  ].join("\n");
  conn.notify("textDocument/didOpen", { textDocument: { uri: URI, version: 1, text } });
  conn.request("textDocument/completion", {
    textDocument: { uri: URI },
    position: { line: 6, character: "\tНовСтрока.".length },
  });
  const res = conn.sent[conn.sent.length - 1] as JsonRpcResponse;
  const items = (res.result as { items: { label: string; kind: number }[] }).items;
  const labels = items.map((i) => i.label);
  for (const label of ["Идентификатор", "Использование", "Представление"]) {
    assert.ok(labels.includes(label), labels.join(","));
  }
  const ident = items.find((i) => i.label === "Идентификатор") as { kind: number };
  assert.equal(ident.kind, 5, "колонка — поле (CompletionItemKind.Field)");
});

test("hover: тип НовСтрока — строка таблицы с колонками", () => {
  const { conn } = setup();
  const text = [
    "Процедура П()",
    "\tТ = Новый ТаблицаЗначений;",
    '\tТ.Колонки.Добавить("Код");',
    "\tСтр = Т.Добавить();",
    "\tСообщить(Стр.Код);",
    "КонецПроцедуры",
  ].join("\n");
  conn.notify("textDocument/didOpen", { textDocument: { uri: URI, version: 1, text } });
  // Наведение на `Стр` в присваивании.
  conn.request("textDocument/hover", {
    textDocument: { uri: URI },
    position: { line: 3, character: 3 },
  });
  const res = conn.sent[conn.sent.length - 1] as JsonRpcResponse;
  assert.ok(res.result, "hover должен вернуть тип");
  const value = (res.result as { contents: { value: string } }).contents.value;
  assert.match(value, /СтрокаТаблицыЗначений<\{.*Код/);
});

// ===== комплит в позиции типа: `СправочникСсылка.` =====

const DECLS_FOR_TYPE_COMPLETION = [
  "Тип НоменклатураСсылка = Структура<{ Артикул: Строка }>;",
  "Тип СкладыСсылка = Структура<{ Код: Строка }>;",
  "#1c СправочникСсылка.Номенклатура = НоменклатураСсылка;",
  "#1c СправочникСсылка.Склады = СкладыСсылка;",
  "#1c Справочники.Номенклатура = НоменклатураМенеджер;",
  "#1c Справочники.Склады = СкладыМенеджер;",
].join("\n");

function setupWithDecls() {
  const conn = new FakeConnection();
  const server = new TypedBslServer(conn, { strict: false, decls: [DECLS_FOR_TYPE_COMPLETION] });
  server.listen();
  conn.request("initialize", { processId: null, rootUri: null, capabilities: {} });
  conn.notify("initialized", {});
  return { conn };
}

function completionLabels(conn: FakeConnection, text: string, line: number, character: number): string[] {
  const uri = "file:///tmp/type-completion.tsl";
  conn.notify("textDocument/didOpen", { textDocument: { uri, version: 1, text } });
  conn.request("textDocument/completion", { textDocument: { uri }, position: { line, character } });
  const res = conn.sent[conn.sent.length - 1] as JsonRpcResponse;
  return ((res.result as { items?: { label: string }[] })?.items ?? []).map((i) => i.label);
}

test("completion: `Номенклатура: СправочникСсылка.` — объекты метаданных", () => {
  const { conn } = setupWithDecls();
  const text = "Процедура П(Номенклатура: СправочникСсылка.\nКонецПроцедуры";
  const labels = completionLabels(conn, text, 0, "Процедура П(Номенклатура: СправочникСсылка.".length);
  assert.deepEqual(labels, ["Номенклатура", "Склады"]);
});

test("completion: `СправочникСсылка.Ном` — фильтр по префиксу", () => {
  const { conn } = setupWithDecls();
  const text = "Процедура П()\n\tНоменклатура: СправочникСсылка.Ном\nКонецПроцедуры";
  const labels = completionLabels(conn, text, 1, "\tНоменклатура: СправочникСсылка.Ном".length);
  assert.deepEqual(labels, ["Номенклатура"]);
});

test("completion: `Новый СправочникСсылка.` и `Тип X = СправочникСсылка.`", () => {
  const { conn } = setupWithDecls();
  const t1 = "Процедура П()\n\tХ = Новый СправочникСсылка.\nКонецПроцедуры";
  assert.deepEqual(completionLabels(conn, t1, 1, "\tХ = Новый СправочникСсылка.".length), ["Номенклатура", "Склады"]);
  const t2 = "Тип СкладСсылка = СправочникСсылка.\n";
  assert.deepEqual(completionLabels(conn, t2, 0, "Тип СкладСсылка = СправочникСсылка.".length), ["Номенклатура", "Склады"]);
});

test("completion: `Справочники.` работает после completeForCompletion", () => {
  const { conn } = setupWithDecls();
  const text = "Процедура П()\n\tХ = Справочники.\nКонецПроцедуры";
  assert.deepEqual(completionLabels(conn, text, 1, "\tХ = Справочники.".length), ["Номенклатура", "Склады"]);
});

// ===== observationOf: тип переменной не перетирается выражением `Имя.Метод(…)` =====

test("completion: `Объект.` после вызова `Объект.Метод(…)` — тип переменной, а не Неопределено", () => {
  const { conn } = setup();
  const text = [
    "Процедура П()",
    "\tМассивРезультатов = Новый Массив();",
    "\tПока Истина Цикл",
    "\t\tМассивРезультатов.Добавить({ Номенклатура: 1 });",
    "\tКонецЦикла;",
    "\tМассивРезультатов.",
    "КонецПроцедуры",
  ].join("\n");
  conn.notify("textDocument/didOpen", { textDocument: { uri: URI, version: 1, text } });
  conn.request("textDocument/completion", {
    textDocument: { uri: URI },
    position: { line: 5, character: "\tМассивРезультатов.".length },
  });
  const res = conn.sent[conn.sent.length - 1] as JsonRpcResponse;
  const labels = ((res.result as { items?: { label: string }[] })?.items ?? []).map((i) => i.label);
  assert.ok(labels.includes("Добавить"), labels.join(","));
  assert.ok(labels.includes("Сортировать"), labels.join(","));
});

test("completion: `Объект.` после вложенной функции и вызова `Объект.Метод(…)` — методы Объекта", () => {
  const { conn } = setup();
  const text = [
    "Процедура П()",
    "\tМассивРезультатов = Новый Массив();",
    "\tПока Истина Цикл",
    "\t\tМассивРезультатов.Добавить({ А: 1 });",
    "\tКонецЦикла;",
    "\tФункция ДатаГТД(НомерГТД: Строка)",
    "\t\tВозврат НомерГТД;",
    "\tКонецФункции;",
    "\tМассивРезультатов.",
    "\tМассивРезультатов.Сортировать((a, b) => 0);",
    "КонецПроцедуры",
  ].join("\n");
  conn.notify("textDocument/didOpen", { textDocument: { uri: URI, version: 1, text } });
  conn.request("textDocument/completion", {
    textDocument: { uri: URI },
    position: { line: 8, character: "\tМассивРезультатов.".length },
  });
  const res = conn.sent[conn.sent.length - 1] as JsonRpcResponse;
  const labels = ((res.result as { items?: { label: string }[] })?.items ?? []).map((i) => i.label);
  assert.ok(labels.includes("Добавить"), labels.join(","));
});
