#!/usr/bin/env node
// typed1c CLI: check / build.

import { readFileSync, writeFileSync } from "node:fs";
import { basename, extname, dirname, join } from "node:path";
import { compile } from "../compile.js";
import { formatDiagnostic } from "../diagnostics.js";
import { makeQueryColumns } from "../tooling/query-columns.js";

interface Args {
  command: "check" | "build" | "help";
  file: string | null;
  out: string | null;
  strict: boolean;
  compat: boolean;
  lineMap: boolean;
  returnCheck: "off" | "warn" | "error" | null;
  /** Декларации `tsl decls` (типы конфигурации). */
  decls: string[];
}

function usage(): string {
  return `typed1c — компилятор Typed BSL (.tsl) в .bsl

Usage:
  typed1c check <file.tsl> [--strict] [--compat] [--decls <file>…] [--return-check=…]
  typed1c build <file.tsl> [-o <file.bsl>] [--strict] [--compat] [--decls <file>…]
                [--no-linemap] [--return-check=…]

  --compat        режим совместимости с обычным 1С (до 8.3.9): мягкие проверки;
                  позволяет проверять обычные .bsl как .tsl
  --decls <file>  декларации из "tsl decls" (СправочникСсылка.X, перечисления,
                  реквизиты конфигурации); флаг можно повторять

Commands:
  check   проверить типы (без записи файла)
  build   сгенерировать .bsl и карту строк "<out>.map.json"
`;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    command: "help",
    file: null,
    out: null,
    strict: false,
    compat: false,
    lineMap: true,
    returnCheck: null,
    decls: [],
  };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--strict") args.strict = true;
    else if (a === "--compat") args.compat = true;
    else if (a === "--no-linemap") args.lineMap = false;
    else if (a.startsWith("--return-check=")) {
      const v = a.slice("--return-check=".length);
      if (v === "off" || v === "warn" || v === "error") args.returnCheck = v;
    }
    else if (a === "--decls" || a.startsWith("--decls=")) {
      const v = a.startsWith("--decls=") ? a.slice("--decls=".length) : argv[++i];
      if (v) args.decls.push(v);
    }
    else if (a === "-o" || a === "--out") {
      i++;
      args.out = argv[i] ?? null;
    } else if (a === "-h" || a === "--help") args.command = "help";
    else if (a === "check" || a === "build") args.command = a;
    else rest.push(a);
  }
  args.file = rest[0] ?? null;
  return args;
}

function main(): number {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === "help" || !args.file) {
    process.stdout.write(usage());
    return args.command === "help" ? 0 : 2;
  }

  let source: string;
  try {
    source = readFileSync(args.file, "utf8");
  } catch {
    process.stderr.write(`Не удалось прочитать файл: ${args.file}\n`);
    return 2;
  }

  const decls = args.decls.map((f) => readFileSync(f, "utf8"));
  const result = compile(source, {
    file: args.file,
    strict: args.strict,
    compat: args.compat,
    returnCheck: args.returnCheck ?? undefined,
    decls: decls.length > 0 ? decls : undefined,
    // Литералы `"ВЫБРАТЬ …"` типизируются по тем же декларациям, что и
    // `--decls` (в LSP/playground это работает всегда; здесь — при --decls).
    queryColumns: makeQueryColumns(decls),
  });

  if (result.diagnostics.length > 0) {
    for (const d of result.diagnostics) {
      process.stderr.write(formatDiagnostic(d) + "\n");
    }
  }

  if (result.hasErrors) {
    const errorCount = result.diagnostics.filter((d) => d.severity === "error").length;
    process.stderr.write(`\nОшибок: ${errorCount}\n`);
    return 1;
  }

  if (args.command === "check") {
    process.stdout.write(`OK: ${args.file} — ошибок нет\n`);
    return 0;
  }

  const outPath = args.out ?? defaultOutPath(args.file);
  writeFileSync(outPath, result.bsl, "utf8");
  process.stdout.write(`Сгенерировано: ${outPath}\n`);

  if (args.lineMap) {
    const mapPath = outPath + ".map.json";
    writeFileSync(mapPath, JSON.stringify(result.lineMap, null, 2) + "\n", "utf8");
    process.stdout.write(`Карта строк:   ${mapPath}\n`);
  }

  const warnings = result.diagnostics.length;
  if (warnings > 0) {
    process.stdout.write(`Предупреждений: ${warnings}\n`);
  }
  return 0;
}

function defaultOutPath(input: string): string {
  const dir = dirname(input);
  const base = basename(input, extname(input));
  return join(dir, base + ".bsl");
}

process.exit(main());
