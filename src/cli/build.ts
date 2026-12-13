#!/usr/bin/env node
// `tsl build <dir>` / `tsl build <file.tsl>` — сборка `.tsl` в зеркальные `.bsl`
// проекта EDT, плюс `tsl watch` и `tsl adopt`.

import { watch } from "node:fs";
import { resolve } from "node:path";
import { formatDiagnostic } from "../diagnostics.js";
import { adopt, buildModule, buildProject, loadProject } from "./build-project.js";
import type { TslProject } from "./build-project.js";
import type { BuildOutcome } from "./build-project.js";

function usage(): string {
  return `tsl build — сборка .tsl в .bsl проекта EDT (зеркальная раскладка)

Usage:
  tsl build <проект|файл.tsl> [--check] [--force] [--no-linemap]
  tsl watch <проект> [--no-linemap]
  tsl adopt <файл.bsl>

  src/tsl/<путь>.tsl  →  src/<путь>.bsl
  tsl.json (в корне проекта): { "tslDir": "src/tsl", "decls": ["decls.tsl"], "compat": true }

  --check   только проверить (не писать .bsl)
  --force   записать и поверх .bsl без маркера tsl (обычно такой файл не трогаем)
`;
}

function report(o: BuildOutcome, root: string): void {
  // Предупреждения выводятся один раз: в ветке на успехе или на ошибке ниже.
  void 0;
  const rel = (p: string): string => p.startsWith(root) ? p.slice(root.length + 1) : p;
  if (o.status === "error") {
    const n = o.diagnostics.filter((d) => d.severity === "error").length;
    process.stderr.write(`✖ ${rel(o.tsl)} — ошибок: ${n}\n`);
    // Ошибки и предупреждения по модулю — видны и при провале.
    for (const d of o.diagnostics.filter((x) => x.severity === "error" || x.severity === "warning")) {
      process.stderr.write(formatDiagnostic(d) + "\n");
    }
  } else if (o.status === "blocked") {
    process.stderr.write(`✖ ${rel(o.tsl)} → ${rel(o.bsl)}: ${o.reason} (захват: tsl adopt ${rel(o.bsl)})\n`);
  } else if (o.status === "unchanged") {
    process.stdout.write(`= ${rel(o.tsl)} → ${rel(o.bsl)}\n`);
  } else {
    // Предупреждения — тоже видны (для успешной сборки).
    for (const w of o.diagnostics.filter((d) => d.severity === "warning")) {
      process.stderr.write(formatDiagnostic(w) + "\n");
    }
    process.stdout.write(`+ ${rel(o.tsl)} → ${rel(o.bsl)} (${o.kind})\n`);
  }
}

function main(): number {
  const argv = process.argv.slice(2);
  let command: "build" | "watch" | "adopt" = "build";
  let target: string | null = null;
  let check = false;
  let force = false;
  let lineMap = true;
  for (const a of argv) {
    if (a === "--check") check = true;
    else if (a === "--force") force = true;
    else if (a === "--no-linemap") lineMap = false;
    else if (a === "build" || a === "watch" || a === "adopt") command = a;
    else if (a === "-h" || a === "--help") {
      process.stdout.write(usage());
      return 0;
    } else if (!target) target = a;
  }
  if (!target) {
    process.stdout.write(usage());
    return 2;
  }
  const path = resolve(target);

  if (command === "adopt") {
    const project = loadProject(path);
    try {
      const r = adopt(project, path);
      process.stdout.write(`Захвачен: ${r.bsl} → ${r.tsl}\n`);
      return 0;
    } catch (e) {
      process.stderr.write(`${(e as Error).message}\n`);
      return 1;
    }
  }

  const isFile = path.endsWith(".tsl");
  const project = loadProject(path);

  if (command === "watch") {
    return watchProject(project, { lineMap });
  }

  const outcomes = isFile
    ? [buildModule(project, path, { force, lineMap, dry: check })]
    : buildProject(project, { force, lineMap, dry: check });
  for (const o of outcomes) report(o, project.root);
  const failed = outcomes.some((o) => o.status === "error" || o.status === "blocked");
  if (process.env.BDBG) for (const o of outcomes) console.error("OUT", o.status, o.tsl);
  const written = outcomes.filter((o) => o.status === "written").length;
  process.stdout.write(`\nМодулей: ${outcomes.length}, записано: ${written}${check ? " (проверка)" : ""}\n`);
  return failed ? 1 : 0;
}

function watchProject(project: TslProject, options: { lineMap: boolean }): number {
  const build = (tsl: string): void => {
    try {
      const o = buildModule(project, tsl, options);
      report(o, project.root);
    } catch (e) {
      process.stderr.write(`${tsl}: ${(e as Error).message}\n`);
    }
  };
  process.stdout.write(`Слежу за ${project.tslDir}…\n`);
  const started = buildProject(project, options);
  // Первичная сборка: цели без маркера — предупредить, остальное — записать.
  for (const o of started) report(o, project.root);
  watch(project.tslDir, { recursive: true }, (_event, file) => {
    const name = typeof file === "string" ? file : "";
    if (!name.endsWith(".tsl")) return;
    build(resolve(project.tslDir, name));
  });
  return 0;
}

process.exit(main());
