#!/usr/bin/env node
// `tsl queries` — типизация результатов запросов 1С по текстам в исходниках.
//
// Находит литералы `"ВЫБРАТЬ …"` в `.bsl`/`.tsl`, разбирает колонки и выводит
// их типы по декларациям (`tsl decls`). Режимы:
//   (по умолчанию) — человекочитаемый отчёт;
//   --json         — машинный вывод (для LSP/CI);
//   --coverage     — только итог покрытия.

import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { buildMetadataModel } from "../tooling/query-model.js";
import { parseQuery, renderQueryTypeAlias } from "../tooling/query.js";
import { extractQueries } from "../tooling/query-extract.js";

interface Args {
  decls: string[];
  files: string[];
  json: boolean;
  coverage: boolean;
  /** Режим `--types`: печатать декларации `Тип … = ТекстЗапроса<…>`. */
  types: boolean;
}

function usage(): string {
  return `tsl queries — типы колонок запросов 1С из исходников

Usage:
  tsl queries <file.bsl|file.tsl>... --decls <file.tsl> [--json] [--coverage] [--types]

Options:
  --decls <file>   декларации из \`tsl decls\` (можно несколько)
  --json           машинный вывод: [{file, line, columns: [{name, type}]}]
  --coverage       только сводка покрытия
  --types          готовая декларация для каждого запроса:
                   \`Тип Отчёт_Файл_788 = ТекстЗапроса<Структура<{…}>>\`
`;
}

function parseArgs(argv: string[]): Args | null {
  const args: Args = { decls: [], files: [], json: false, coverage: false, types: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") return null;
    else if (a === "--json") args.json = true;
    else if (a === "--types") args.types = true;
    else if (a === "--coverage") args.coverage = true;
    else if (a === "--decls") {
      const v = argv[++i];
      if (v) args.decls.push(v);
    } else if (a.startsWith("--decls=")) args.decls.push(a.slice("--decls=".length));
    else args.files.push(a);
  }
  if (args.decls.length === 0 || args.files.length === 0) return null;
  return args;
}

/** Имя типа запроса: `<Модуль>_<Строка>` (без расширения и каталогов). */
function queryTypeName(file: string, line: number): string {
  const base = file.split(/[\\/]/).pop() ?? "Модуль";
  const name = base.replace(/\.[^.]+$/, "").replace(/[^A-Za-zА-Яа-яЁё0-9_]/g, "_");
  return `${name}_${line}`;
}

function formatType(t: ReturnType<typeof parseQuery>["columns"][number]["type"]): string {
  switch (t.kind) {
    case "primitive":
      return t.name;
    case "ref":
      return t.ref;
    case "dynamic":
      return "Любой";
    case "union":
      return t.members.map(formatType).join(" | ");
  }
}

function main(): number {
  const args = parseArgs(process.argv.slice(2));
  if (!args) {
    process.stdout.write(usage());
    return process.argv.length > 2 ? 2 : 0;
  }
  const model = buildMetadataModel(args.decls);

  let totalQueries = 0;
  let fullyTyped = 0;
  let totalColumns = 0;
  let typedColumns = 0;
  const json: unknown[] = [];

  for (const file of args.files) {
    const ext = extname(file).toLowerCase();
    if (ext !== ".bsl" && ext !== ".tsl") continue;
    let source: string;
    try {
      source = readFileSync(file, "utf8");
    } catch {
      process.stderr.write(`Не удалось прочитать файл: ${file}\n`);
      return 2;
    }
    for (const q of extractQueries(source)) {
      const parsed = parseQuery(q.text, model);
      totalQueries++;
      const typed = parsed.columns.filter((c) => c.type.kind !== "dynamic").length;
      totalColumns += parsed.columns.length;
      typedColumns += typed;
      if (parsed.columns.length > 0 && typed === parsed.columns.length) fullyTyped++;

      if (args.json) {
        json.push({
          file,
          line: q.line,
          columns: parsed.columns.map((c) => ({ name: c.name, type: c.type })),
        });
        continue;
      }
      if (args.coverage) continue;
      if (args.types) {
        process.stdout.write(`// ${file}:${q.line}\n`);
        process.stdout.write(renderQueryTypeAlias(queryTypeName(file, q.line), parsed.columns) + "\n");
        continue;
      }

      process.stdout.write(`${file}:${q.line} — колонок ${parsed.columns.length}, типизировано ${typed}\n`);
      for (const c of parsed.columns) {
        const mark = c.type.kind === "dynamic" ? " ⟂" : "  ";
        process.stdout.write(`${mark} ${c.name}: ${formatType(c.type)}\n`);
      }
      for (const e of parsed.errors) process.stdout.write(`   ! ${e}\n`);
    }
  }

  if (args.json) {
    process.stdout.write(JSON.stringify(json, null, 2) + "\n");
    return 0;
  }
  // В режиме деклараций итоговая сводка — только в stderr (stdout — валидный .tsl).
  if (args.types) {
    const pctT = totalColumns > 0 ? Math.round((typedColumns / totalColumns) * 100) : 0;
    process.stderr.write(`// запросов ${totalQueries}, полностью ${fullyTyped}, колонок ${typedColumns} из ${totalColumns} (${pctT}%)\n`);
    return 0;
  }

  const pct = totalColumns > 0 ? Math.round((typedColumns / totalColumns) * 100) : 0;
  process.stdout.write(
    `\nЗапросов ${totalQueries}, полностью типизировано ${fullyTyped}, ` +
      `колонок ${typedColumns} из ${totalColumns} (${pct}%)\n`,
  );
  return 0;
}

process.exit(main());
