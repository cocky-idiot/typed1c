#!/usr/bin/env node
// `tsl serve` — фон для проекта EDT: сборка `.tsl → .bsl` и LSP на TCP.
//
//   tsl serve --project <dir> [--port 0] [--decls path] [--compat] [--out addr.json]
//
// Порядок: декларации (из `tsl.json`/`--decls`) собираются и кешируются,
// затем все `.tsl` собираются в зеркальные `.bsl` (маркер-защита та же, что у
// `tsl build`), потом поднимается LSP для редактора. Файл `--out` позволяет
// клиенту узнать порт.

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { buildProject, loadProject } from "./build-project.js";
import { detectDeclsSource, loadDeclsText } from "../lsp/decls.js";
import { TcpConnection } from "../lsp/connection.js";
import { TypedBslServer } from "../lsp/server.js";

export interface ServeOptions {
  projectDir: string;
  port: number;
  decls: string[];
  compat: boolean;
}

/** Все декларации проекта: тексты для LSP и пути для сборки. */
export function loadProjectDecls(options: ServeOptions): { texts: string[]; paths: string[] } {
  const project = loadProject(options.projectDir);
  const paths = options.decls.length > 0 ? options.decls : project.decls;
  const texts: string[] = [];
  for (const path of paths) {
    const source = detectDeclsSource(path);
    if (!source) continue;
    const cache = source.kind === "tsl" ? undefined : join(source.path, ".decls.generated.tsl");
    const text = loadDeclsText(source, cache);
    if (text) texts.push(text);
  }
  return { texts, paths };
}

function usage(): string {
  return `tsl serve — сборка и LSP для проекта EDT

Usage:
  tsl serve --project <dir> [--port <n>] [--decls <path>] [--compat] [--out <addr.json>]

  --project   корень проекта обработки/расширения (с tsl.json и src/)
  --port      TCP-порт LSP (0 — свободный)
  --decls     декларации: .tsl, XML-выгрузка конфигурации или проект EDT
  --compat    мягкие проверки обычного 1С-кода
  --out       записать адрес сервера: JSON { port, root }
`;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  let project: string | null = null;
  let port = 0;
  const decls: string[] = [];
  let compat = false;
  let out: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") {
      process.stdout.write(usage());
      return 0;
    }
    if (a === "--project") project = argv[++i] ?? null;
    else if (a.startsWith("--project=")) project = a.slice("--project=".length);
    else if (a === "--port") port = Number(argv[++i] ?? "0");
    else if (a === "--decls") decls.push(argv[++i]!);
    else if (a.startsWith("--decls=")) decls.push(a.slice("--decls=".length));
    else if (a === "--compat") compat = true;
    else if (a === "--out") out = argv[++i] ?? null;
  }
  if (!project) {
    process.stdout.write(usage());
    return 2;
  }

  const { texts, paths } = loadProjectDecls({ projectDir: project, port, decls, compat });

  // Первичная сборка `.tsl → .bsl` (до подключения редактора).
  const root = loadProject(project);
  if (paths.length > 0) root.decls = paths.map((p) => resolve(p));
  const results = buildProject(root, { lineMap: true });
  for (const r of results) {
    if (r.status === "error") process.stderr.write(`✖ ${r.tsl}\n`);
    if (r.status === "blocked") process.stderr.write(`✖ ${r.bsl}: ${r.reason}\n`);
  }

  const server = createServer((socket) => {
    const lsp = new TypedBslServer(new TcpConnection(socket), { strict: false, compat, decls: texts });
    lsp.listen();
  });
  const bound = await new Promise<number>((ok, fail) => {
    server.on("error", fail);
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      ok(typeof addr === "object" && addr ? addr.port : 0);
    });
  });
  process.stdout.write(`tsl serve: ${root.root}, LSP 127.0.0.1:${bound}\n`);
  if (out) writeFileSync(out, JSON.stringify({ port: bound, root: root.root }) + "\n", "utf8");
  return 0;
}

// Запускается только как команда (`node serve.js …`), не при импорте из тестов.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then(
    (code) => {
      if (code !== 0) process.exit(code);
    },
    (e) => {
      process.stderr.write(`${(e as Error).message}\n`);
      process.exit(1);
    },
  );
}
