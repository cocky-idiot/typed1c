import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TypedBslServer } from "../src/lsp/server.js";
import type { Connection, IncomingMessage, JsonRpcNotification, JsonRpcResponse } from "../src/lsp/connection.js";

/** Фейковое соединение с отправленными сообщениями. */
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
Тип СкладыСсылка = Структура<{ Наименование: Строка, Код: Строка }>;
#1c СправочникСсылка.Склады = СкладыСсылка;
#1c Справочники.Склады = СкладыСсылка;
`;

/** Открыть документ; `wait` — дождаться отложенной полной проверки. */
async function open(
  text: string,
  wait = false,
  options: { decls?: string[] } = {},
): Promise<{ code: string; message: string }[]> {
  const conn = new FakeConnection();
  const server = new TypedBslServer(conn, {
    strict: false,
    compat: true,
    decls: options.decls ?? [DECLS],
  });
  server.listen();
  const dir = mkdtempSync(join(tmpdir(), "tsl-diag-"));
  const file = join(dir, "ObjectModule.tsl");
  writeFileSync(file, text, "utf8");
  const uri = "file://" + file;
  conn.receive({
    jsonrpc: "2.0",
    method: "textDocument/didOpen",
    params: { textDocument: { uri, languageId: "tsl", version: 1, text } },
  });
  if (wait) await new Promise((r) => setTimeout(r, 300));
  for (let i = conn.sent.length - 1; i >= 0; i--) {
    const m = conn.sent[i] as {
      method?: string;
      params?: { uri?: string; diagnostics?: { code: string; message: string }[] };
    };
    if (m.method === "textDocument/publishDiagnostics" && m.params?.uri === uri) return m.params.diagnostics ?? [];
  }
  return [];
}

test("лёгкая диагностика не заглушает отсутствие деклараций мусором", async () => {
  // С декларациями лёгкий проход не публикуется (он не видит типов
  // конфигурации и давал бы ложные W3080/W3090): проверяем без деклараций.
  const diags = await open(
    `Процедура П()
	Х: Число = "строка" + 1;
КонецПроцедуры
`,
    false,
    { decls: [] },
  );
  assert.ok(diags.length > 0, JSON.stringify(diags));
  assert.ok(diags.every((d) => d.code.startsWith("E3") || d.code === "E2001"), JSON.stringify(diags));
});

test("полная проверка с декларациями приходит следующим тиком", async () => {
  const diags = await open(
    `Процедура П(Н: СправочникСсылка.Склады)
	Сообщить(Н.Опечатка);
КонецПроцедуры
`,
    true,
  );
  assert.ok(diags.some((d) => d.code === "E3032"), JSON.stringify(diags));
});
