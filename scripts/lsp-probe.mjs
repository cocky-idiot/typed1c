// Реальный LSP-клиент поверх stdio: запустить `tsl lsp`, открыть файл,
// дождаться диагностики. Для ручных проверок:
//   node scripts/lsp-probe.mjs <file.tsl> [--decls path] [--compat]
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, "..", "dist", "src", "cli", "lsp.js");

const argv = process.argv.slice(2);
const file = argv.find((a) => !a.startsWith("--") && !["--decls"].includes(a));
if (!file) {
  console.error("usage: lsp-probe <file.tsl> [--decls <path>] [--compat]");
  process.exit(2);
}
const decls = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--decls" && argv[i + 1]) decls.push(argv[i + 1]);
}
const compat = argv.includes("--compat");

const text = readFileSync(file, "utf8");
const uri = "file://" + resolve(file);
const args = [cli];
for (const d of decls) args.push("--decls", d);
if (compat) args.push("--compat");
const child = spawn(process.execPath, args, { stdio: ["pipe", "pipe", "inherit"] });

let buffer = Buffer.alloc(0);
const send = (msg) => {
  const body = JSON.stringify(msg);
  child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
};

const got = (msg) => {
  if (msg.method === "textDocument/publishDiagnostics" && msg.params.uri === uri) {
    const diags = msg.params.diagnostics;
    console.log(`диагностик: ${diags.length}`);
    for (const d of diags) {
      const sev = d.severity === 1 ? "error" : d.severity === 2 ? "warning" : "info";
      const line = d.range.start.line + 1;
      console.log(`${sev} ${d.code} строка ${line}: ${d.message}`);
    }
    child.kill();
    process.exit(0);
  }
};

child.stdout.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const head = buffer.indexOf("\r\n\r\n");
    if (head < 0) return;
    const m = /Content-Length:\s*(\d+)/i.exec(buffer.slice(0, head).toString("ascii"));
    if (!m) {
      buffer = buffer.slice(head + 4);
      continue;
    }
    const len = Number(m[1]);
    if (buffer.length < head + 4 + len) return;
    const body = buffer.slice(head + 4, head + 4 + len).toString("utf8");
    buffer = buffer.slice(head + 4 + len);
    try {
      got(JSON.parse(body));
    } catch {
      /* не JSON — пропускаем */
    }
  }
});

send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { capabilities: {} } });
send({ jsonrpc: "2.0", method: "initialized", params: {} });
send({
  jsonrpc: "2.0",
  method: "textDocument/didOpen",
  params: { textDocument: { uri, languageId: "tsl", version: 1, text } },
});
setTimeout(() => {
  console.error("lsp-probe: нет диагностики за 15 с (декларации большие?)");
  child.kill();
  process.exit(1);
}, 15000);
