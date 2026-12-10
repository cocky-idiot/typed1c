#!/usr/bin/env node
// `tsl project` — project-wide checking of .tsl modules and cross-module calls.

import { resolve } from "node:path";
import { checkProject, describeProject } from "../checker/project.js";
import { isDirectory } from "../tooling/generate.js";

function usage(): string {
  return `tsl project — проверка проекта Typed BSL (.tsl) целиком

Usage:
  tsl project <dir> [--strict] [--allow-all-modules] [--return-check=off|warn|error]

Options:
  --strict              строгая проверка каждого модуля
  --allow-all-modules   считать все модули проекта видимыми при вызове экспортов
  --return-check        политика для функций без возврата: off | warn | error
`;
}

function main(): number {
  const argv = process.argv.slice(2);
  let root: string | null = null;
  let strict = false;
  let allowAll = false;
  let returnCheck: "off" | "warn" | "error" | undefined;
  for (const a of argv) {
    if (a === "--strict") strict = true;
    else if (a.startsWith("--return-check=")) {
      const v = a.slice("--return-check=".length);
      if (v === "off" || v === "warn" || v === "error") returnCheck = v;
    }
    else if (a === "--allow-all-modules") allowAll = true;
    else if (a === "-h" || a === "--help") {
      process.stdout.write(usage());
      return 0;
    } else if (!root) root = a;
    else {
      process.stdout.write(usage());
      return 2;
    }
  }
  if (!root) {
    process.stdout.write(usage());
    return 2;
  }
  const dir = resolve(root);
  if (!isDirectory(dir)) {
    process.stderr.write(`Не найден каталог проекта: ${dir}\n`);
    return 2;
  }

  const result = checkProject({ root: dir, strict, allowAllModules: allowAll, returnCheck });
  for (const d of result.diagnostics) {
    process.stderr.write(`${d.file}:${d.line}:${d.column}: ${d.severity} ${d.code}: ${d.message}\n`);
  }
  process.stdout.write(`${describeProject(result)}\n`);
  return result.diagnostics.some((d) => d.severity === "error") ? 1 : 0;
}

process.exit(main());
