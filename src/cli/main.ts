#!/usr/bin/env node
// typed1c CLI: check / build.

import { readFileSync, writeFileSync } from "node:fs";
import { basename, extname, dirname, join } from "node:path";
import { parse } from "../parser/parser.js";
import { emit } from "../codegen/emitter.js";
import { check } from "../checker/checker.js";
import { formatDiagnostic } from "../diagnostics.js";

interface Args {
  command: "check" | "build" | "help";
  file: string | null;
  out: string | null;
  strict: boolean;
  lineMap: boolean;
}

function usage(): string {
  return `typed1c — компилятор Typed BSL (.tsl) в .bsl

Usage:
  typed1c check <file.tsl> [--strict]
  typed1c build <file.tsl> [-o <file.bsl>] [--strict] [--no-linemap]

Commands:
  check   проверить типы (без записи файла)
  build   сгенерировать .bsl и карту строк "<out>.map.json"
`;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { command: "help", file: null, out: null, strict: false, lineMap: true };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--strict") args.strict = true;
    else if (a === "--no-linemap") args.lineMap = false;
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

  const { file, diagnostics } = parse(args.file, source);

  if (!diagnostics.hasErrors) {
    check(file, { strict: args.strict }, diagnostics);
  }

  if (diagnostics.items.length > 0) {
    for (const d of diagnostics.items) {
      process.stderr.write(formatDiagnostic(d) + "\n");
    }
  }

  if (diagnostics.hasErrors) {
    process.stderr.write(`\nОшибок: ${diagnostics.errorCount}\n`);
    return 1;
  }

  if (args.command === "check") {
    process.stdout.write(`OK: ${args.file} — ошибок нет\n`);
    return 0;
  }

  const { bsl, lineMap } = emit(file);
  const outPath = args.out ?? defaultOutPath(args.file);
  writeFileSync(outPath, bsl, "utf8");
  process.stdout.write(`Сгенерировано: ${outPath}\n`);

  if (args.lineMap) {
    const mapPath = outPath + ".map.json";
    writeFileSync(mapPath, JSON.stringify(lineMap, null, 2) + "\n", "utf8");
    process.stdout.write(`Карта строк:   ${mapPath}\n`);
  }

  if (diagnostics.items.length > 0) {
    process.stdout.write(`Предупреждений: ${diagnostics.items.length}\n`);
  }
  return 0;
}

function defaultOutPath(input: string): string {
  const dir = dirname(input);
  const base = basename(input, extname(input));
  return join(dir, base + ".bsl");
}

process.exit(main());
