#!/usr/bin/env node
// Составляет галерею автодополнения: находит в файле места `Имя.` и
// фиксирует, что отдаёт сервер. Используется и для ручной проверки (HTML),
// и в тестах — чтобы «подсказки в реальном коде» проверялись без VS Code.
//
// node scripts/completion-gallery.mjs <file.tsl> [--decls d.tsl] [--out dir]
//
// Выход: `completion-gallery.data.js` (window.GALLERY) для index.html
// и строка «провал: N» — код возврата 1, если где-то пусто.

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const lsp = join(here, "..", "dist", "src", "cli", "lsp.js");

const argv = process.argv.slice(2);
const file = argv.find((a) => !a.startsWith("--") && argv[argv.indexOf(a) - 1] !== "--decls" && argv[argv.indexOf(a) - 1] !== "--out");
const opt = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : fallback;
};
if (!file) {
  console.error("usage: completion-gallery <file.tsl> [--decls d.tsl] [--out dir]");
  process.exit(2);
}
const decls = opt("--decls", null);
const outDir = opt("--out", here + "/completion-gallery");

const text = readFileSync(file, "utf8");
const lines = text.split("\n");

// Места для подсказок: `Имя.` в коде (последний символ — точка).
const spots = [];
lines.forEach((line, lineIdx) => {
  // Комментарии не считаем: там `Имя.` встречается в тексте.
  if (line.trimStart().startsWith("//")) return;
  // Место подсказки — `Имя.` в конце строки (пробелы и отступ не важны).
  const trimmed = line.trimEnd();
  const m = /([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)\.$/.exec(trimmed);
  if (m) spots.push({ line: lineIdx, char: trimmed.length, receiver: m[1] });
});
if (spots.length === 0) {
  console.log("в файле нет мест вида `Имя.`");
  process.exit(0);
}

const uri = "file://" + resolve(file);
const args = [lsp, "--compat"];
if (decls) args.push("--decls", decls);
const proc = spawn(process.execPath, args, { stdio: ["pipe", "pipe", "inherit"] });
let buf = Buffer.alloc(0);
const send = (o) => {
  const b = JSON.stringify(o);
  proc.stdin.write(`Content-Length: ${Buffer.byteLength(b)}\r\n\r\n${b}`);
};
const results = new Map();
let nextId = 2;

proc.stdout.on("data", (d) => {
  buf = Buffer.concat([buf, d]);
  for (;;) {
    const h = buf.indexOf("\r\n\r\n");
    if (h < 0) return;
    const lenMatch = /Content-Length:\s*(\d+)/i.exec(buf.slice(0, h).toString("ascii"));
    const len = Number(lenMatch?.[1] ?? 0);
    if (buf.length < h + 4 + len) return;
    const m = JSON.parse(buf.slice(h + 4, h + 4 + len).toString("utf8"));
    buf = buf.slice(h + 4 + len);
    if (m.id === 1) {
      send({ jsonrpc: "2.0", method: "initialized", params: {} });
      send({ jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri, languageId: "tsl", version: 1, text } } });
      for (const spot of spots) {
        const id = nextId++;
        results.set(id, spot);
        send({ jsonrpc: "2.0", id, method: "textDocument/completion", params: { textDocument: { uri }, position: { line: spot.line, character: spot.char } } });
      }
    }
    const spot = results.get(m.id);
    if (spot) {
      spot.items = m.result?.items ?? [];
      if ([...results.values()].every((s) => s.items)) finish();
    }
  }
});

function finish() {
  const gallery = [...results.values()].map((s) => ({
    title: `строка ${s.line + 1}: ${s.receiver}.`,
    source: lines.slice(Math.max(0, s.line - 1), s.line + 2).join("\n"),
    line: Math.min(1, s.line),
    char: s.char,
    items: s.items.map((i) => ({ label: i.label, detail: i.detail })),
  }));
  writeFileSync(join(outDir, "completion-gallery.data.js"), `window.GALLERY = ${JSON.stringify(gallery, null, 2)};\n`, "utf8");
  const empty = gallery.filter((g) => g.items.length === 0);
  for (const g of gallery) {
    console.log(`${g.items.length ? "✔" : "✖"} ${g.title}: ${g.items.length} шт${g.items.length ? " — " + g.items.slice(0, 6).map((i) => i.label).join(", ") : ""}`);
  }
  console.log(`\n${gallery.length} мест, пусто: ${empty.length}. Галерея: ${join(outDir, "index.html")}`);
  process.exit(empty.length > 0 ? 1 : 0);
}

send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { capabilities: {} } });
setTimeout(() => {
  console.log("timeout");
  process.exit(1);
}, 60000);
