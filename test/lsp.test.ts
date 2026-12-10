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
