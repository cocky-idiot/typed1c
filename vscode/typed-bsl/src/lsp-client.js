/**
 * Клиент LSP расширения Typed BSL: один штатный vscode.LanguageClient на всё —
 * диагностика, completion, hover, переход к определению. Раньше было два
 * самодельных клиента (диагностика + мост подсказок), каждый со своим
 * процессом и своим разбором деклараций — отсюда тормоза и рассинхрон.
 *
 * Пакет `vscode-languageclient` — зависимость расширения (устанавливается
 * `npm install` в каталоге плагина, упаковывается `vsce package`).
 */

const vscode = require("vscode");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/** Канал «Typed BSL» в Output — чтобы видеть, что и почему происходит. */
let channel = null;
function log(line) {
  if (!channel) channel = vscode.window.createOutputChannel("Typed BSL");
  channel.appendLine(line);
}

let client = null;
/** Фабрика server-опций (перечитывает настройки при каждом вызове). */
let serverFactory = null;

/** Каталог с `dist/src/cli/lsp.js`: настройка, `node_modules`, рядом с плагином. */
function findCliRoot() {
  const cfg = vscode.workspace.getConfiguration("typedBsl");
  const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  const expand = (p) => (p && p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p);
  const configured = (cfg.get("cliRoot", "") ?? "").toString().trim();
  const candidates = [
    // Явная настройка — первым (абсолютный путь, в т.ч. `C:\…`), «~» раскрывается.
    configured ? expand(configured) : "",
    // Рядом с расширением (монорепа: vscode/typed-bsl → ../../.. — корень typed1c;
    // внутри .vsix рядом лежит node_modules/typed1c).
    path.resolve(__dirname, "..", "..", ".."),
    path.join(path.resolve(__dirname, ".."), "node_modules", "typed1c"),
    // В зависимости рабочей области: <папка>/node_modules/typed1c.
    ...roots.map((r) => path.join(r, "node_modules", "typed1c")),
    // Дефолтная раскладка разработки (кросс-платформенно: ~/projects/typed1c).
    expand("~/projects/typed1c"),
    // Текущий каталог процесса (когда VS Code запущен из корня typed1c).
    process.cwd(),
  ].filter(Boolean);
  return candidates.find((r) => fs.existsSync(path.join(r, "dist", "src", "cli", "lsp.js"))) ?? null;
}

/** Декларации: настройка `typedBsl.decls` (абсолютный путь или от корня рабочей области). */
function findDecls() {
  const raw = vscode.workspace.getConfiguration("typedBsl").get("decls", "decls.tsl");
  const expand = (p) => (p && p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p);
  const candidates = [];
  const full = expand(raw);
  if (path.isAbsolute(full)) candidates.push(full);
  for (const f of vscode.workspace.workspaceFolders ?? []) candidates.push(path.join(f.uri.fsPath, raw));
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

/**
 * Сервер: `tsl lsp` по stdio. Запуск через `process.execPath` с
 * `ELECTRON_RUN_AS_NODE=1` — иначе в Code OSS стартует окно Electron вместо
 * Node-скрипта и сервер молчит.
 */
function serverOptions(TransportKind) {
  const cliRoot = findCliRoot();
  const serverModule = cliRoot ? path.join(cliRoot, "dist", "src", "cli", "lsp.js") : null;
  if (!serverModule) return null;
  const cfg = vscode.workspace.getConfiguration("typedBsl");
  const args = [];
  const decls = findDecls();
  if (decls) args.push("--decls", decls);
  if (cfg.get("compat", true)) args.push("--compat");
  if (cfg.get("strict", false)) args.push("--strict");
  const inspectPort = (cfg.get("lspInspect") ?? "").toString();
  log(`LSP: ${process.execPath} ${serverModule} ${args.join(" ")}`);

  // `vscode-languageclient` ждёт модуль и транспорт: `cp.fork` с
  // `ELECTRON_RUN_AS_NODE=1` запускает эталонный Node внутри Code OSS.
  const server = {
    module: serverModule,
    // `--decls`/`--compat` передаются ОДИН раз — через `args`. Без этой строки
    // LanguageClient запускал сервер без деклараций, и при каждом перезапуске
    // (после правки/сигнала) клиент отдавал только `--stdio`, а декларации
    // терялись: сервер видел обычный 1С-код и сыпал W3080/W3090.
    args,
    transport: TransportKind.stdio,
    options: {
      execArgv: inspectPort ? [`--inspect=${inspectPort}`] : [],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    },
  };
  return { run: server, debug: server };
}

/** Общие опции LanguageClient. */
function languageClientOptions() {
  return {
    documentSelector: [{ scheme: "file", language: "tsl" }],
    outputChannel: channel ?? vscode.window.createOutputChannel("Typed BSL"),
  };
}

/** Подключить сервер. Возвращает клиент или null (LSP не запущен). */
async function activateLsp(context) {
  let LanguageClient;
  let TransportKind;
  try {
    ({ LanguageClient, TransportKind } = require("vscode-languageclient/node"));
  } catch {
    log("vscode-languageclient не найден — выполните npm install в vscode/typed-bsl");
    vscode.window.showWarningMessage(
      "Typed BSL: не установлен vscode-languageclient — выполните `npm install` в каталоге расширения",
    );
    return null;
  }

  // `serverOptions` читает настройки при каждом обращении — поэтому изменения
  // `typedBsl.strict`/`compat`/`decls` применяются перезапуском LSP без Reload.
  serverFactory = () => serverOptions(TransportKind);
  let server = serverFactory();
  if (!server) {
    log("LSP-скрипт не найден ни в cliRoot, ни в node_modules, ни рядом с плагином");
    vscode.window.showWarningMessage(
      "Typed BSL: не найден dist/src/cli/lsp.js — задайте typedBsl.cliRoot или соберите typed1c (npm run build)",
    );
    return null;
  }

  client = new LanguageClient(
    "typed-bsl",
    "Typed BSL",
    server,
    languageClientOptions(),
  );
  context.subscriptions.push(client);
  client.onDidChangeState((e) => log(`LSP состояние: ${JSON.stringify(e)}`));
  await client.start();
  log("LSP запущен");
  return client;
}

function deactivateLsp() {
  if (client) client.stop();
  client = null;
}

/** Текущий клиент (для провайдера подсказок). */
function currentClient() {
  return client;
}

/**
 * Перезапустить LSP с ПЕРЕЧИТЫВАНИЕМ настроек (`typedBsl.strict`/`compat`/`decls`):
 * старый клиент останавливается, создаётся новый с свежими `args` и сервером.
 * Вызывается командой «перезапустить LSP» и при изменении настроек.
 */
async function restartLsp(context) {
  if (!serverFactory) return null;
  const server = serverFactory();
  if (!server) return null;
  if (client) {
    try {
      await client.stop();
    } catch {
      /* старый клиент мог не успеть стартовать */
    }
  }
  let LanguageClient;
  try {
    ({ LanguageClient } = require("vscode-languageclient/node"));
  } catch {
    log("vscode-languageclient не найден");
    return null;
  }
  client = new LanguageClient("typed-bsl", "Typed BSL", server, languageClientOptions());
  context?.subscriptions?.push(client);
  client.onDidChangeState((e) => log(`LSP состояние: ${JSON.stringify(e)}`));
  await client.start();
  log("LSP перезапущен с новыми настройками");
  return client;
}

module.exports = { activateLsp, deactivateLsp, log, currentClient, restartLsp };
