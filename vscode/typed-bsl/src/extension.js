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
const { activateLsp } = require("./lsp-client.js");

function settings() {
  const cfg = vscode.workspace.getConfiguration("typedBsl");
  return {
    decls: cfg.get("decls", "decls.tsl"),
    compat: cfg.get("compat", true),
    strict: cfg.get("strict", false),
  };
}

/** Корень проекта EDT: вверх от файла до `tsl.json` или каталога `src`. */
function projectRoot(filePath) {
  let dir = path.dirname(filePath);
  for (;;) {
    if (fs.existsSync(path.join(dir, "tsl.json"))) return dir;
    if (fs.existsSync(path.join(dir, "src"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? dir;
    dir = parent;
  }
}

/** CLI из пакета typed1c (node_modules или рядом с расширением). */
function cliScript(root, name) {
  const candidates = [
    path.join(root, "node_modules", "typed1c", "dist", "src", "cli", name),
    path.resolve(__dirname, "..", "..", "..", "dist", "src", "cli", name),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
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

function activate(context) {
  // Диагностика/hover — через `tsl lsp` (нативный клиент без зависимостей).
  activateLsp(context);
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
