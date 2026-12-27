#!/usr/bin/env node
// `tsl decls` — generated Typed BSL declarations from a 1C config dump.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describeObjects, isDirectory, loadObjects, renderDeclarations, type ConfigKind } from "../tooling/generate.js";

const KINDS: ConfigKind[] = [
  "Catalogs",
  "Documents",
  "ExchangePlans",
  "ChartOfCharacteristicTypes",
  "Enums",
  "AccumulationRegisters",
  "InformationRegisters",
  "CommonModules",
];

interface Args {
  configDir: string | null;
  kinds: ConfigKind[];
  only: string | null;
  limit: number | null;
  out: string | null;
  managerAliases: boolean;
  notes: boolean;
}

function usage(): string {
  return `tsl decls — генерация деклараций Typed BSL из выгрузки конфигурации 1С

Usage:
  tsl decls <configDir> [-o <file.tsl>] [--kind <Catalogs,Documents>]
                        [--only <regex>] [--limit <n>] [--no-manager] [--no-notes]

Options:
  -o, --out <file>     путь к выходному .tsl (по умолчанию stdout)
  --kind <list>        какие категории сканировать (по умолчанию все)
  --only <regex>       только объекты, чьё имя соответствует regex
  --limit <n>          ограничить количество объектов (для быстрой проверки)
  --no-manager         не генерировать '<Объект>Менеджер' псевдонимы
  --no-notes           не выводить комментарии с реквизитами и ТЧ
`;
}

function parseArgs(argv: string[]): Args | null {
  const args: Args = {
    configDir: null,
    kinds: [],
    only: null,
    limit: null,
    out: null,
    managerAliases: true,
    notes: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-o" || a === "--out") args.out = argv[++i] ?? null;
    else if (a === "--kind") {
      const raw = (argv[++i] ?? "").split(",").map((k) => k.trim()).filter(Boolean);
      args.kinds = raw.filter((k): k is ConfigKind => (KINDS as string[]).includes(k));
      if (args.kinds.length === 0) return null;
    } else if (a === "--only") args.only = argv[++i] ?? null;
    else if (a === "--limit") args.limit = Number(argv[++i] ?? "0");
    else if (a === "--no-manager") args.managerAliases = false;
    else if (a === "--no-notes") args.notes = false;
    else if (a === "-h" || a === "--help") return null;
    else if (!args.configDir) args.configDir = a;
    else return null;
  }
  if (!args.configDir) return null;
  return args;
}

function main(): number {
  const args = parseArgs(process.argv.slice(2));
  if (!args || !args.configDir) {
    process.stdout.write(usage());
    return args ? 2 : 0;
  }
  const configDir = resolve(args.configDir);
  if (!isDirectory(configDir)) {
    process.stderr.write(`Не найден каталог конфигурации: ${configDir}\n`);
    return 2;
  }

  const objects = loadObjects({
    configDir,
    kinds: args.kinds.length > 0 ? args.kinds : undefined,
    only: args.only ? new RegExp(args.only, "i") : undefined,
    limit: args.limit ?? undefined,
  });

  const text = renderDeclarations(objects, {
    managerAliases: args.managerAliases,
    notes: args.notes,
  });

  if (args.out) {
    const outPath = resolve(args.out);
    writeFileSync(outPath, text, "utf8");
    process.stdout.write(`Сгенерировано: ${outPath}\n`);
    process.stdout.write(`Объекты: ${describeObjects(objects)}\n`);
  } else {
    process.stdout.write(text + "\n");
    process.stderr.write(`Объекты: ${describeObjects(objects)}\n`);
  }
  return 0;
}

process.exit(main());
