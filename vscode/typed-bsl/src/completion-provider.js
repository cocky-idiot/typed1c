// Провайдер автодополнения через штатный API VS Code.
//
// VS Code не показывает предложения, если LSP не подключён его собственным
// клиентом; зато `registerCompletionItemProvider` он вызывает гарантированно.
// Поэтому подсказки делаем здесь, а сам разбор — тот же `tsl lsp`
// (запрос `textDocument/completion` через open stdio-соединение).

const vscode = require("vscode");
const cp = require("node:child_process");
const path = require("node:path");
const os = require("node:os");

const LANGUAGE_ID = "tsl";

/** Простой stdio-клиент для запросов completion к серверу. */
class CompletionBridge {
  constructor(cliRoot, compat, log) {
    this.cliRoot = cliRoot;
    this.compat = compat;
    this.log = log ?? (() => {});
    this.proc = null;
    this.buffer = Buffer.alloc(0);
    this.nextId = 1;
    this.pending = new Map();
    this.docs = new Map();
    this.ready = Promise.resolve();
    this.onReady = null;
  }

  start() {
    const script = path.join(this.cliRoot, "dist", "src", "cli", "lsp.js");
    // Декларации конфигурации: настройка `typedBsl.decls` или `decls.tsl`
    // корня рабочей области (целевая папка EDT или выгрузки конфигуратора).
    const args = [script, ...(this.compat ? ["--compat"] : [])];
    const decls = findDecls();
    if (decls) args.push("--decls", decls);
    this.log(`lsp: ${args.join(" ")}`);
    this.proc = cp.spawn(process.execPath, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", LSPDBG2: "1" },
    });
    this.proc.stdout.on("data", (d) => this.onData(d));
    // stderr сервера — в журнал (ошибки/стек не теряем).
    this.proc.stderr.on("data", (d) => this.log(`lsp stderr: ${String(d).trim().slice(0, 500)}`));
    this.proc.on("exit", () => {
      this.proc = null;
      this.docs.clear();
    });
    const initId = this.nextId++;
    this.send({ jsonrpc: "2.0", id: initId, method: "initialize", params: { capabilities: {} } });
    this.ready = new Promise((resolve) => {
      this.onReady = resolve;
    });
  }

  send(msg) {
    if (!this.proc) return;
    const body = JSON.stringify(msg);
    this.proc.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  }

  request(method, params, timeoutMs = 20000) {
    return new Promise((resolve) => {
      if (!this.proc) {
        resolve({ items: [] });
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ items: [] });
      }, timeoutMs);
      this.pending.set(id, (res) => {
        clearTimeout(timer);
        resolve(res);
      });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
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
    if (msg.id === undefined) return;
    if (msg.result && msg.result.capabilities) {
      // Ответ на initialize — можно слать didOpen/initialized/completion.
      this.send({ jsonrpc: "2.0", method: "initialized", params: {} });
      if (this.onReady) {
        this.onReady();
        this.onReady = null;
      }
      return;
    }
    const resolve = this.pending.get(msg.id);
    if (!resolve) return;
    this.pending.delete(msg.id);
    // Completion — `{ items }`, hover — `{ contents, range }`: отдаём как есть.
    resolve(msg.result);
  }

  async complete(document, position) {
    if (!this.proc) this.start();
    await this.ready;
    const uri = document.uri.toString();
    const text = document.getText();
    if (!this.docs.has(uri) || !this.docs.get(uri)) {
      this.docs.set(uri, true);
      this.send({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri, languageId: LANGUAGE_ID, version: document.version, text } },
      });
    } else {
      this.send({
        jsonrpc: "2.0",
        method: "textDocument/didChange",
        params: {
          textDocument: { uri, version: document.version },
          contentChanges: [{ text }],
        },
      });
    }
    // VS Code при `Ctrl+Space` посреди слова (`От|образить`) шлёт позицию,
    // после которой идёт остаток слова. Сервер берёт префикс до курсора —
    // просим позицию в начале слова, чтобы префикс был пустым.
    const lineText = document.lineAt(position.line).text;
    let col = position.character;
    while (col > 0 && /[A-Za-zА-Яа-яЁё_0-9]/.test(lineText[col - 1] ?? "")) col--;
    // Если слова после точки нет (`Числа.|`), а провайдер вызван в начале
    // строки/на отступе — всё равно просим после точки.
    if (col === 0 || lineText[col - 1] !== ".") {
      const dot = lineText.lastIndexOf(".");
      if (dot >= 0 && position.character > dot) col = dot + 1;
    }
    this.log(`completion позиция → ${position.line}:${col} (было ${position.character}), отступ=${JSON.stringify(lineText.slice(0, col))}`);
    // Точка остаётся: `Числа.` → приёмник `Числа`, префикс `''`.
    // Галерея/CLI проверяют файл на диске, а VS Code — буфер редактора.
    // Для отладки сохраняем ровно то, что спрашиваем (текст и позицию),
    // чтобы можно было прогнать `debug.js` по этому снимку.
    try {
      require("node:fs").writeFileSync(
        require("node:path").join(require("node:os").tmpdir(), "tsl-completion-snapshot.json"),
        JSON.stringify({ file: document.uri.fsPath, line: position.line, char: col, text }, null, 0),
      );
    } catch {
      /* снимок не критичен */
    }
    const res = await this.request("textDocument/completion", {
      textDocument: { uri },
      position: { line: position.line, character: col },
    });
    return Array.isArray(res) ? res : res?.items ?? [];
  }

  /** `textDocument/hover`: выведенный тип под курсором. */
  async hover(document, position) {
    if (!this.proc) this.start();
    await this.ready;
    const uri = document.uri.toString();
    const text = document.getText();
    if (!this.docs.has(uri)) {
      this.docs.set(uri, true);
      this.send({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri, languageId: LANGUAGE_ID, version: document.version, text } },
      });
    } else {
      this.send({
        jsonrpc: "2.0",
        method: "textDocument/didChange",
        params: { textDocument: { uri, version: document.version }, contentChanges: [{ text }] },
      });
    }
    const res = await this.request("textDocument/hover", {
      textDocument: { uri },
      position: { line: position.line, character: position.character },
    });
    this.log(`hover ${position.line}:${position.character} → ${JSON.stringify(res?.contents?.value ?? null)}`);
    return res;
  }

  stop() {
    if (this.proc) this.proc.kill();
    this.proc = null;
  }
}

/** Пакет typed1c: настройка `cliRoot`, `node_modules` проекта, рядом с плагином. */
function findCliRoot(workspaceRoot) {
  const cfg = vscode.workspace.getConfiguration("typedBsl");
  const raw = cfg.get("cliRoot", "~/projects/typed1c");
  const fromSettings = raw && raw.startsWith("~") ? path.join(os.homedir(), raw.slice(1)) : raw;
  const candidates = [fromSettings, path.join(workspaceRoot ?? "", "node_modules", "typed1c"),
    path.resolve(__dirname, "..", "..", "..")];
  return candidates.find((p) => p && require("node:fs").existsSync(path.join(p, "dist", "src", "cli", "lsp.js"))) ?? null;
}

/**
 * Декларации (`decls.tsl`) для сервера: настройка `typedBsl.decls` или
 * файл в корне рабочей области. Без них подсказки по `Склад.` (возврат
 * методов менеджера) не работают.
 */
function findDecls() {
  const fs = require("node:fs");
  const cfg = vscode.workspace.getConfiguration("typedBsl");
  const raw = cfg.get("decls", "decls.tsl");
  const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  const candidates = [];
  const expand = (p) => (p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p);
  if (raw && path.isAbsolute(expand(raw))) candidates.push(expand(raw));
  for (const folder of folders) {
    // Корень рабочей области и его подпапки до `src` (папка EDT/выгрузки).
    candidates.push(path.join(folder, raw));
    let cur = folder;
    for (let i = 0; i < 6; i++) {
      candidates.push(path.join(cur, raw));
      cur = path.dirname(cur);
      if (cur === path.dirname(cur)) break;
    }
  }
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

function activateCompletion(context, log) {
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const cliRoot = findCliRoot(workspaceRoot);
  if (!cliRoot) {
    log("completion: не найден пакет typed1c (typedBsl.cliRoot)");
    return;
  }
  const compat = vscode.workspace.getConfiguration("typedBsl").get("compat", true);
  const bridge = new CompletionBridge(cliRoot, compat, log);

  const provider = vscode.languages.registerCompletionItemProvider(
    { language: LANGUAGE_ID },
    {
      async provideCompletionItems(document, position, ctx) {
        const t0 = Date.now();
        try {
          log(`completion вызов (${ctx?.triggerKind ?? "?"}): ${document.fileName.split("/").pop()} ${position.line}:${position.character} «${document.lineAt(position.line).text.slice(Math.max(0, position.character - 12), position.character)}»`);
          const items = await bridge.complete(document, position);
          log(`completion: ${items.length} за ${Date.now() - t0} мс: ${items.map((i) => i.label).slice(0, 6).join(", ")}`);
          return items.map((i) => {
            const item = new vscode.CompletionItem(i.label, i.kind === 2 ? vscode.CompletionItemKind.Method : vscode.CompletionItemKind.Property);
            item.detail = i.detail;
            item.filterText = i.label;
            return item;
          });
        } catch (e) {
          // Любая ошибка провайдера = «нет предложений» без объяснений:
          // пишем её в канал и не роняем расширение.
          log(`completion: ошибка ${(e && e.stack) || e}`);
          return [];
        }
      },
    },
    ".",
  );
  // Hover: выведенный тип под курсором (`Склад` → `СправочникСсылка.Склады`).
  // VS Code не рендерит hover стороннего LSP-клиента, поэтому спускаемся
  // тем же мостом к `textDocument/hover` сервера.
  const hoverProvider = vscode.languages.registerHoverProvider(
    { language: LANGUAGE_ID },
    {
      async provideHover(document, position) {
        try {
          const hover = await bridge.hover(document, position);
          const md = typeof hover?.contents === "string" ? hover.contents : hover?.contents?.value ?? "";
          if (!md) return undefined;
          const range = hover.range
            ? new vscode.Range(hover.range.start.line, hover.range.start.character, hover.range.end.line, hover.range.end.character)
            : undefined;
          return new vscode.Hover(new vscode.MarkdownString(md), range);
        } catch (e) {
          log(`hover: ошибка ${(e && e.stack) || e}`);
          return undefined;
        }
      },
    },
  );
  context.subscriptions.push(provider, hoverProvider, { dispose: () => bridge.stop() });
}

module.exports = { activateCompletion };
