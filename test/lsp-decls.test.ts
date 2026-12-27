import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TypedBslServer } from "../src/lsp/server.js";
import type { Connection, IncomingMessage, JsonRpcNotification, JsonRpcResponse } from "../src/lsp/connection.js";

/** Фейковое соединение: копит отправленное и умеет «принять» сообщение. */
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

const DECLS = `
Тип СкладыСсылка = Структура<{ Наименование: Строка }>;
#1c СправочникСсылка.Склады = СкладыСсылка;
#1c Справочники.Склады = СкладыСсылка;
`;

/** Открыть `text` как документ и вернуть диагностики по нему. */
async function check(text: string): Promise<{ code: string; message: string }[]> {
  const conn = new FakeConnection();
  const server = new TypedBslServer(conn, { strict: false, compat: true, decls: [DECLS] });
  server.listen();
  const dir = mkdtempSync(join(tmpdir(), "tsl-lsp-"));
  const file = join(dir, "ObjectModule.tsl");
  writeFileSync(file, text, "utf8");
  const uri = "file://" + file;
  conn.receive({
    jsonrpc: "2.0",
    method: "textDocument/didOpen",
    params: { textDocument: { uri, languageId: "tsl", version: 1, text } },
  });
  // Полная проверка с декларациями — следующим тиком.
  await new Promise((r) => setTimeout(r, 200));
  for (let i = conn.sent.length - 1; i >= 0; i--) {
    const m = conn.sent[i] as {
      method?: string;
      params?: { uri?: string; diagnostics?: { code: string; message: string }[] };
    };
    if (m.method === "textDocument/publishDiagnostics" && m.params?.uri === uri) return m.params.diagnostics ?? [];
  }
  return [];
}

test("LSP: декларации конфигурации дают типы метаданных", async () => {
  const diags = await check(`Процедура П(Н: СправочникСсылка.Склады)
	Сообщить(Н.Наименование);
КонецПроцедуры
`);
  assert.ok(!diags.some((d) => d.code.startsWith("E")), JSON.stringify(diags));
});

test("LSP: опечатка в реквизите метаданных — ошибка в диагностике (отложенно)", async () => {
  const diags = await check(`Процедура П(Н: СправочникСсылка.Склады)
	Сообщить(Н.Опечатка);
КонецПроцедуры
`);
  assert.ok(diags.some((d) => d.code === "E3032"), JSON.stringify(diags));
});

test("LSP hover: `Д = Документы.X.СоздатьДокумент()` → ДокументОбъект.X", async () => {
  const decls = `
Тип ВозвратТоваровОтКлиентаСсылка = Структура<{ Номер: Строка }>;
#1c ДокументСсылка.ВозвратТоваровОтКлиента = ВозвратТоваровОтКлиентаСсылка;
#1c ДокументОбъект.ВозвратТоваровОтКлиента = ВозвратТоваровОтКлиентаСсылка;
Тип ВозвратТоваровОтКлиентаМенеджер = ВозвратТоваровОтКлиента.Менеджер;
#1c Документы.ВозвратТоваровОтКлиента = ВозвратТоваровОтКлиентаМенеджер;
`;
  const conn = new FakeConnection();
  const server = new TypedBslServer(conn, { strict: false, compat: true, decls: [decls] });
  server.listen();
  const text = `Процедура П()
	Д = Документы.ВозвратТоваровОтКлиента.СоздатьДокумент();
КонецПроцедуры`;
  const dir = mkdtempSync(join(tmpdir(), "tsl-lsp-"));
  const file = join(dir, "ObjectModule.tsl");
  writeFileSync(file, text, "utf8");
  const uri = "file://" + file;
  conn.receive({
    jsonrpc: "2.0",
    method: "textDocument/didOpen",
    params: { textDocument: { uri, languageId: "tsl", version: 1, text } },
  });
  conn.receive({
    jsonrpc: "2.0",
    id: 1,
    method: "textDocument/hover",
    params: { textDocument: { uri }, position: { line: 1, character: 2 } },
  });
  const hover = [...conn.sent].reverse().find((m) => (m as { id?: number }).id === 1) as
    | { result?: { contents?: { value?: string } } }
    | undefined;
  const value = hover?.result?.contents?.value ?? "";
  assert.match(value, /ДокументОбъект\.ВозвратТоваровОтКлиента/, value);
});
