#!/usr/bin/env node
// `tsl debug <file.tsl> [--decls decls.tsl] [--line N] [--char N] [--decls-mode]`
//
// Один инструмент для проверки подсказок без VS Code: открывает документ в
// `tsl lsp`, печатает диагностику и — по позиции курсора — список completion.
// Если курсор не указан, берётся последняя строка и конец строки.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const file = argv.find((a) => !a.startsWith("--") && !/^-?\d+$/.test(a));
if (!file) {
  console.error("usage: tsl debug <file.tsl> [--decls d.tsl] [--line N] [--char N]");
  process.exit(2);
}
const opt = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const decls = opt("--decls");
const text = readFileSync(file, "utf8");
const lines = text.split("\n");
const line = Number(opt("--line") ?? String(lines.length - 1));
const char = Number(opt("--char") ?? String((lines[line] ?? "").length));

// `debug.js` лежит рядом с `lsp.js` в dist/src/cli.
const cli = resolve(dirname(fileURLToPath(import.meta.url)), "lsp.js");
const args = [cli, "--compat"];
if (decls) args.push("--decls", decls);

const uri = "file://" + resolve(file);
const proc = spawn(process.execPath, args, { stdio: ["pipe", "pipe", "inherit"] });
let buf = Buffer.alloc(0);
let didOpenAt = 0;
const t0 = Date.now();
const send = (o: unknown): void => {
  const b = JSON.stringify(o);
  proc.stdin.write(`Content-Length: ${Buffer.byteLength(b)}\r\n\r\n${b}`);
};

proc.stdout.on("data", (d) => {
  buf = Buffer.concat([buf, d]);
  for (;;) {
    const h = buf.indexOf("\r\n\r\n");
    if (h < 0) return;
    const len = Number(/Content-Length:\s*(\d+)/i.exec(buf.slice(0, h).toString("ascii"))![1]);
    if (buf.length < h + 4 + len) return;
    const m = JSON.parse(buf.slice(h + 4, h + 4 + len).toString("utf8"));
    buf = buf.slice(h + 4 + len);
    if (m.id === 1) {
      send({ jsonrpc: "2.0", method: "initialized", params: {} });
      send({ jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri, languageId: "tsl", version: 1, text } } });
      didOpenAt = Date.now();
      send({ jsonrpc: "2.0", id: 2, method: "textDocument/completion", params: { textDocument: { uri }, position: { line, character: char } } });
    }
    if (m.id === 2) {
      const items = m.result?.items ?? [];
      console.log(`completion ${line}:${char} (${Date.now() - t0} мс): ${items.length} шт`);
      for (const i of items.slice(0, 12)) console.log(`  ${i.label} ${i.detail ?? ""}`);
      console.log(`строка: ${JSON.stringify(lines[line] ?? "")}`);
      console.log(`до курсора: ${JSON.stringify((lines[line] ?? "").slice(0, char))}`);
      setTimeout(() => process.exit(0), 100);
    }
    if (m.method === "textDocument/publishDiagnostics") {
      console.log(`диагностика (${Date.now() - didOpenAt} мс): ${m.params.diagnostics.length}`);
      for (const d of m.params.diagnostics) console.log(`  ${d.severity === 1 ? "error" : "warning"} ${d.code} стр.${d.range.start.line + 1}: ${d.message}`);
    }
  }
});

send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { capabilities: {} } });
setTimeout(() => {
  console.log("timeout");
  process.exit(1);
}, 30000);
