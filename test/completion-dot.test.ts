import { test } from "node:test";
import assert from "node:assert/strict";
import { TypedBslServer } from "../src/lsp/server.js";
import type { Connection, IncomingMessage, JsonRpcNotification, JsonRpcResponse } from "../src/lsp/connection.js";

class FakeConnection implements Connection {
  readonly sent: unknown[] = [];
  private handler: ((msg: IncomingMessage) => void) | null = null;
  send(msg: JsonRpcResponse | JsonRpcNotification): void {
    this.sent.push(msg);
  }
  onMessage(handler: (msg: IncomingMessage) => void): void {
    this.handler = handler;
  }
  onClose(): void {}
  listen(): void {}
  receive(msg: IncomingMessage): void {
    this.handler?.(msg);
  }
}

async function complete(text: string, line: number, character: number): Promise<string[]> {
  const conn = new FakeConnection();
  const server = new TypedBslServer(conn, { strict: false, compat: true });
  server.listen();
  const uri = "file:///tmp/dot.tsl";
  conn.receive({ jsonrpc: "2.0", id: 1, method: "initialize", params: { capabilities: {} } });
  conn.receive({ jsonrpc: "2.0", method: "initialized", params: {} });
  conn.receive({ jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri, languageId: "tsl", version: 1, text } } });
  conn.receive({ jsonrpc: "2.0", id: 2, method: "textDocument/completion", params: { textDocument: { uri }, position: { line, character } } });
  const res = conn.sent.find((m) => (m as { id?: number }).id === 2) as { result?: { items?: { label: string }[] } };
  return (res?.result?.items ?? []).map((i) => i.label);
}

test("подсказки после `ЧХ.` (переменная от функции с возвратом-литералом структуры)", async () => {
  const text = `Функция ВернутьТипизированнуюСтуктуру2()
	Возврат {
		ЧислоЖоп: 3,
		РазмерЖоп: 21
	}
КонецФункции

Процедура Тест()
	ЧХ = ВернутьТипизированнуюСтуктуру2();
	Ключи = ЧХ.
КонецПроцедуры`;
  const labels = await complete(text, 9, "\tКлючи = ЧХ.".length);
  assert.ok(labels.includes("ЧислоЖоп"), labels.join(","));
  assert.ok(labels.includes("РазмерЖоп"), labels.join(","));
});

test("регресс: `Числа.` и `Склад.` в том же модуле с битыми строками", async () => {
  const text = `Функция Сумма(Числа: Массив<Число>)
	Возврат Числа.
КонецФункции

Процедура Тест()
	Числа.
КонецПроцедуры`;
  const labels = await complete(text, 5, "\tЧисла.".length);
  assert.ok(labels.includes("Отобразить"), labels.join(","));
  assert.ok(labels.includes("Добавить"), labels.join(","));
});
