// Расширение VS Code для Typed BSL.
//
// 1. Диагностика и hover — через `tsl lsp` (stdio, декларации из настроек).
// 2. При сохранении `.tsl` — `tsl build` собирает зеркальный `.bsl` в проект
//    EDT, чтобы EDT видел модуль как «написанный руками».
// 3. Команды: сборка/проверка текущего модуля, захват `.bsl` в `.tsl`.

const vscode = require("vscode");
const cp = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { activateLsp, currentClient, log, restartLsp } = require("./lsp-client.js");

function expandHome(p) {
  return p && p.startsWith("~") ? path.join(require("node:os").homedir(), p.slice(1)) : p;
}

function settings() {
  const cfg = vscode.workspace.getConfiguration("typedBsl");
  return {
    decls: cfg.get("decls", "decls.tsl"),
    compat: cfg.get("compat", true),
    strict: cfg.get("strict", false),
    cliRoot: cfg.get("cliRoot", ""),
  };
}

/** Каталог сборки typed1c: `typedBsl.cliRoot`, `node_modules`, рядом с плагином. */
function cliRoot(fallback) {
  const { cliRoot: fromSettings } = settings();
  const candidates = [
    fromSettings ? expandHome(fromSettings) : "",
    path.resolve(__dirname, "..", "..", ".."),
    path.join(path.resolve(__dirname, ".."), "node_modules", "typed1c"),
    path.join(fallback ?? "", "node_modules", "typed1c"),
    expandHome("~/projects/typed1c"),
    process.cwd(),
  ].filter(Boolean);
  return (
    candidates.find((p) => fs.existsSync(path.join(p, "dist", "src", "cli", "build.js"))) ?? null
  );
}

/** Корень проекта: вверх от файла до `tsl.json` или каталога `src`. */
function projectRoot(filePath) {
  let dir = path.dirname(filePath);
  const isDir = (p) => fs.existsSync(p) && fs.statSync(p).isDirectory();
  for (;;) {
    if (fs.existsSync(path.join(dir, "tsl.json"))) return dir;
    // Проект EDT (`src/`) или выгрузка конфигуратора (`Имя.xml` + `Имя/Ext`).
    if (isDir(path.join(dir, "src"))) return dir;
    try {
      if (fs.readdirSync(dir).some((n) => n.endsWith(".xml") && isDir(path.join(dir, n.slice(0, -4), "Ext")))) {
        return dir;
      }
    } catch {
      /* не читается — идём выше */
    }
    const parent = path.dirname(dir);
    if (parent === dir) return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? dir;
    dir = parent;
  }
}

/** CLI-скрипт `dist/src/cli/<name>` из найденного пакета typed1c. */
function cliScript(fallback, name) {
  const base = cliRoot(fallback);
  return base ? path.join(base, "dist", "src", "cli", name) : null;
}

function declsPath(root) {
  const { decls } = settings();
  const full = path.isAbsolute(decls) ? decls : path.join(root, decls);
  return fs.existsSync(full) ? full : null;
}

function buildArgs(root, target) {
  const s = settings();
  const decls = declsPath(root);
  return [target, ...(decls ? ["--decls", decls] : []), ...(s.compat ? ["--compat"] : []), ...(s.strict ? ["--strict"] : [])];
}

/** Собрать `.tsl` (или проект) в `.bsl` проекта EDT. */
function runBuild(target, check) {
  const root = projectRoot(target);
  const cli = cliScript(root, "build.js");
  if (!cli) {
    vscode.window.showErrorMessage("Typed BSL: не найден dist/src/cli/build.js — соберите typed1c (`npm run build`)");
    return;
  }
  const res = cp.spawnSync(process.execPath, [cli, "build", ...buildArgs(root, target), ...(check ? ["--check"] : [])], {
    encoding: "utf8",
    cwd: root,
  });
  const out = (res.stdout || "") + (res.stderr || "");
  if (res.status === 0) {
    vscode.window.setStatusBarMessage(`Typed BSL: ${check ? "проверено" : "собрано"}`, 4000);
  } else {
    vscode.window.showWarningMessage(`Typed BSL: ${out.trim().split("\n").slice(-3).join(" ")}`);
  }
}

async function activate(context) {
  // Один LSP-клиент на всё: диагностика, completion, hover, определение.
  // Подсказки — штатный CompletionItemFeature LanguageClient (сервер
  // объявляет completionProvider в initialize). Свой CompletionItemProvider
  // не регистрируем: два провайдера на textDocument/completion давали дубли
  // в списке VS Code (различались kind, поэтому не сливались).
  const lsp = await activateLsp(context);
  // Команда «проверить дополнение»: печатает в Output, что отдал LSP
  // для позиции курсора — иначе VS Code молча показывает «нет предложений».
  context.subscriptions.push(
    // Диагностика подсказок: что VS Code знает про язык и настройки.
    vscode.commands.registerCommand("typedbsl.suggestSettings", async () => {
      const cfg = vscode.workspace.getConfiguration();
      const keys = [
        "editor.quickSuggestions",
        "editor.suggestOnTriggerCharacters",
        "editor.wordBasedSuggestions",
        "editor.suggest.showMethods",
        "editor.suggest.showProperties",
        "editor.suggest.snippetsPreventQuickSuggestions",
        "editor.quickSuggestionsDelay",
        "editor.suggest.enabled",
        "[tsl]",
      ];
      const lines = keys.map((k) => {
        const v = cfg.inspect(k);
        return `${k}: default=${JSON.stringify(v?.defaultValue)} user=${JSON.stringify(v?.globalValue)} workspace=${JSON.stringify(v?.workspaceValue)}`;
      });
      const doc = await vscode.workspace.openTextDocument({ language: "markdown", content: "```\n" + lines.join("\n") + "\n```" });
      await vscode.window.showTextDocument(doc, { preview: true });
    }),
    vscode.commands.registerCommand("typedbsl.debugCompletion", async () => {
      if (!lsp) {
        vscode.window.showWarningMessage("Typed BSL: LSP не запущен");
        return;
      }
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.languageId !== "tsl") return;
      const doc = editor.document;
      const pos = editor.selection.active;
      // Через тот же LanguageClient: клиент сам синхронизирует документ.
      const res = await lsp.sendRequest("textDocument/completion", {
        textDocument: { uri: doc.uri.toString() },
        position: { line: pos.line, character: pos.character },
      });
      const list = Array.isArray(res) ? res : res?.items ?? [];
      const items = list.map((i) => `${i.label} ${i.detail ?? ""}`);
      vscode.window.showInformationMessage(
        `Typed BSL completion: ${items.length} — ${items.slice(0, 8).join("; ") || "(пусто)"}`,
      );
    }),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("typedbsl.build", () => {
      const editor = vscode.window.activeTextEditor;
      const target = editor && editor.document.fileName.endsWith(".tsl") ? editor.document.fileName : projectRoot(editor?.document.fileName ?? "");
      runBuild(target, false);
    }),
    vscode.commands.registerCommand("typedbsl.check", () => {
      const editor = vscode.window.activeTextEditor;
      const target = editor && editor.document.fileName.endsWith(".tsl") ? editor.document.fileName : projectRoot(editor?.document.fileName ?? "");
      runBuild(target, true);
    }),
    // Перезапуск с перечитыванием настроек (`typedBsl.strict`/`compat`/`decls`).
    vscode.commands.registerCommand("typedbsl.restartServer", async () => {
      await restartLsp(context);
      vscode.window.setStatusBarMessage("Typed BSL: LSP перезапущен", 4000);
    }),
    // Изменили настройку `typedBsl.*` — перезапускаем LSP, чтобы применилось
    // без Reload Window (strict/compat/decls читаются при старте сервера).
    vscode.workspace.onDidChangeConfiguration(async (e) => {
      if (e.affectsConfiguration("typedBsl")) {
        await restartLsp(context);
        vscode.window.setStatusBarMessage("Typed BSL: настройки применены (LSP перезапущен)", 4000);
      }
    }),
    vscode.commands.registerCommand("typedbsl.adopt", () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !editor.document.fileName.endsWith(".bsl")) {
        vscode.window.showWarningMessage("Typed BSL: откройте .bsl для захвата");
        return;
      }
      const root = projectRoot(editor.document.fileName);
      const cli = cliScript(root, "build.js");
      if (!cli) return;
      const res = cp.spawnSync(process.execPath, [cli, "adopt", editor.document.fileName], { encoding: "utf8", cwd: root });
      if (res.status !== 0) vscode.window.showWarningMessage(`Typed BSL: ${(res.stderr || "").trim()}`);
      else vscode.window.showInformationMessage("Typed BSL: модуль захвачен в .tsl");
    }),
    // При сохранении `.tsl` — «.bsl — тень» в проекте EDT.
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (!doc.fileName.endsWith(".tsl")) return;
      runBuild(doc.fileName, false);
    }),
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
