// Клиент LSP расширения Typed BSL (VS Code native API, без
// vscode-languageclient): запускает `tsl lsp` и рисует диагностику.

const vscode = require("vscode");
const cp = require("node:child_process");

const LANGUAGE_ID = "tsl";

/** Канал «Typed BSL» в Output — чтобы видеть, что и почему происходит. */
let channel = null;
function log(line) {
  if (!channel) channel = vscode.window.createOutputChannel("Typed BSL");
  channel.appendLine(line);
}

class TslLspClient {
  constructor(serverPath, args, cwd) {
    this.serverPath = serverPath;
    this.args = args;
    this.cwd = cwd;
    this.proc = null;
    this.buffer = Buffer.alloc(0);
    this.nextId = 1;
    this.docs = new Map(); // uri → text
    this.pending = new Map(); // id → resolve(response)
  }

  start() {
    log(`LSP: ${process.execPath} ${this.serverPath} ${this.args.join(" ")}`);
    log(`LSP cwd: ${this.cwd}`);
    // Настройка `typedBsl.lspInspect` (порт) запускает LSP с `--inspect`, чтобы
    // цепляться отладчиком к серверу (см. launch.json «Attach to tsl lsp»).
    const inspectPort = (vscode.workspace.getConfiguration("typedBsl").get("lspInspect") ?? "").toString();
    const nodeArgs = inspectPort ? [`--inspect=${inspectPort}`] : [];
    // `ELECTRON_RUN_AS_NODE=1` обязателен, если `process.execPath` — Electron
    // (VS Code OSS): иначе он запускает окно вместо Node-скрипта и молчит.
    const spawned = cp.spawn(process.execPath, [...nodeArgs, this.serverPath, ...this.args], {
      stdio: ["pipe", "pipe", "pipe"],
      cwd: this.cwd,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    });
    this.proc = spawned;
    log(`LSP executable: ${process.execPath}${inspectPort ? ` --inspect=${inspectPort}` : ""}`);
    if (process.env.CDBG3) log(`LSP proc: exe=${process.execPath} execArgv=${JSON.stringify(process.execArgv)}`);
    this.proc.stdout.on("data", (chunk) => this.onData(chunk));
    this.proc.stderr.on("data", (chunk) => log(`LSP stderr: ${chunk.toString().trimEnd()}`));
    this.proc.on("error", (e) => log(`LSP не запустился: ${e.message}`));
    this.proc.on("exit", (code, signal) => log(`LSP завершился (${code ?? signal})`));
    this.send({ jsonrpc: "2.0", id: this.nextId++, method: "initialize", params: { capabilities: {} } });
    this.send({ jsonrpc: "2.0", method: "initialized", params: {} });
    for (const [uri, text] of this.docs) {
      this.send({ jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri, languageId: LANGUAGE_ID, version: 1, text } } });
    }
  }

  stop() {
    if (this.proc) {
      this.proc.kill();
      this.proc = null;
    }
  }

  open(uri, text) {
    this.docs.set(uri, text);
    if (!this.proc) return;
    this.send({ jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri, languageId: LANGUAGE_ID, version: 1, text } } });
  }

  /** Запрос к серверу с ожиданием ответа (для отладочной команды). */
  request(method, params, timeoutMs = 20000) {
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        log(`  ${method}: таймаут ${timeoutMs} мс`);
        resolve({ error: { message: "timeout" } });
      }, timeoutMs);
      this.pending.set(id, (res) => {
        clearTimeout(timer);
        resolve(res);
      });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  /** Ручной `textDocument/completion` — для команды «проверить дополнение». */
  async completion(uri, text, line, character) {
    if (!this.docs.has(uri)) this.open(uri, text);
    this.change(uri, text);
    log(`completion: uri=${uri}, длина=${text.length}, поз=${line}:${character}`);
    const res = await this.request("textDocument/completion", {
      textDocument: { uri },
      position: { line, character },
    });
    const items = Array.isArray(res.result) ? res.result : res.result?.items ?? [];
    log(`COMPLETION (${line}:${character}) → ${items.length}: ${items.map((i) => i.label).slice(0, 10).join(", ")}`);
    log(`COMPLETION raw: ${JSON.stringify(res.result ?? res.error).slice(0, 400)}`);
    return { items };
  }

  change(uri, text) {
    this.docs.set(uri, text);
    if (!this.proc) return;
    this.send({
      jsonrpc: "2.0",
      method: "textDocument/didChange",
      params: { textDocument: { uri, version: Date.now() }, contentChanges: [{ text }] },
    });
  }

  close(uri) {
    this.docs.delete(uri);
    if (!this.proc) return;
    this.send({ jsonrpc: "2.0", method: "textDocument/didClose", params: { textDocument: { uri } } });
  }

  send(msg) {
    log(`LSP → ${msg.method ?? "ответ #" + msg.id}`);
    const body = JSON.stringify(msg);
    this.proc.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const head = this.buffer.indexOf("\r\n\r\n");
      if (head < 0) return;
      const m = /Content-Length:\s*(\d+)/i.exec(this.buffer.slice(0, head).toString("ascii"));
      if (!m) {
        this.buffer = this.buffer.slice(head + 4);
        continue;
      }
      const len = Number(m[1]);
      if (this.buffer.length < head + 4 + len) return;
      const body = this.buffer.slice(head + 4, head + 4 + len).toString("utf8");
      this.buffer = this.buffer.slice(head + 4 + len);
      this.onMessage(JSON.parse(body));
    }
  }

  onMessage(msg) {
    if (msg.id !== undefined) {
      const resolve = this.pending.get(msg.id);
      if (resolve) {
        this.pending.delete(msg.id);
        resolve(msg);
      }
      log(`LSP ответ на #${msg.id}: ${msg.error ? "ошибка " + msg.error.message : "ok"}`);
      return;
    }
    if (msg.method !== "textDocument/publishDiagnostics") return;
    log(`LSP диагностика для ${msg.params.uri}: ${msg.params.diagnostics.length}`);
    const uri = vscode.Uri.parse(msg.params.uri);
    const diags = msg.params.diagnostics.map((d) => {
      const range = new vscode.Range(d.range.start.line, d.range.start.character, d.range.end.line, d.range.end.character);
      const diag = new vscode.Diagnostic(range, d.message, d.severity === 1 ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning);
      diag.code = d.code;
      diag.source = "typed-bsl";
      return diag;
    });
    // Коллекция создаётся в `activateLsp`; до неё (или при перезапуске
    // окна) сервер может прислать диагностику — тогда её некуда положить.
    if (collection) collection.set(uri, diags);
  }
}

let client = null;
let collection = null;

function activateLsp(context) {
  collection = vscode.languages.createDiagnosticCollection("typed-bsl");
  context.subscriptions.push(collection);

  const fs = require("node:fs");
  const path = require("node:path");
  const os = require("node:os");
  const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  const cfg = vscode.workspace.getConfiguration("typedBsl");
  const expand = (p) => (p && p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p);
  // Пакет typed1c: настройка `typedBsl.cliRoot`, `node_modules` проекта, рядом с плагином.
  const cliRoots = [
    expand(cfg.get("cliRoot", "~/projects/typed1c")),
    ...roots.map((r) => path.join(r, "node_modules", "typed1c")),
    path.resolve(__dirname, "..", "..", ".."),
  ].filter(Boolean);
  const serverPath =
    cliRoots.map((r) => path.join(r, "dist", "src", "cli", "lsp.js")).find((p) => fs.existsSync(p)) ?? null;
  log(`Расширение активировано. cliRoot=${cfg.get("cliRoot", "(нет)")}, папки: ${roots.join(", ") || "(нет)"}`);
  if (!serverPath) {
    log("LSP-скрипт не найден ни в cliRoot, ни в node_modules, ни рядом с плагином");
    vscode.window.showWarningMessage(
      "Typed BSL: не найден dist/src/cli/lsp.js — задайте typedBsl.cliRoot или соберите typed1c (npm run build)",
    );
    return;
  }
  log(`LSP-скрипт: ${serverPath}`);
  const args = [];
  const decls = cfg.get("decls", "decls.tsl");
  const declsFull = decls.startsWith("/") ? decls : path.join(roots[0] ?? ".", decls);
  if (fs.existsSync(declsFull)) args.push("--decls", declsFull);
  if (cfg.get("compat", true)) args.push("--compat");
  if (cfg.get("strict", false)) args.push("--strict");

  client = new TslLspClient(serverPath, args, roots[0]);
  client.start();

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc) => {
      if (doc.languageId === LANGUAGE_ID) client.open(doc.uri.toString(), doc.getText());
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.languageId === LANGUAGE_ID) client.change(e.document.uri.toString(), e.document.getText());
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      if (doc.languageId === LANGUAGE_ID) {
        client.close(doc.uri.toString());
        collection.delete(doc.uri);
      }
    }),
    { dispose: () => client && client.stop() },
  );
  for (const doc of vscode.workspace.textDocuments) {
    if (doc.languageId === LANGUAGE_ID) client.open(doc.uri.toString(), doc.getText());
  }
  // Ручной completion для отладочной команды.
  return {
    completion: (...a) => (client ? client.completion(...a) : { items: [] }),
    log,
  };
}

function deactivateLsp() {
  if (client) client.stop();
  client = null;
  collection = null;
}

module.exports = { activateLsp, deactivateLsp };
