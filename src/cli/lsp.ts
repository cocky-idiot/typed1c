// `tsl lsp` — Language Server Protocol server over stdio.

import { join } from "node:path";
import { TypedBslServer } from "../lsp/server.js";
import { StdioConnection } from "../lsp/connection.js";
import { detectDeclsSource, loadDeclsText } from "../lsp/decls.js";
import type { DeclsSource } from "../lsp/decls.js";
import { buildMetadataModel } from "../tooling/query-model.js";
import { parseQuery } from "../tooling/query.js";

function usage(): string {
  return `tsl lsp — Language Server для Typed BSL (.tsl) по stdio

Используется редакторами (VS Code и др.) через JSON-RPC 2.0 с framing
Content-Length. Аргументы:
  --strict              строгий режим проверки при публикации диагностик
  --decls <path>        декларации: "tsl decls"-файл, XML-выгрузка
                        конфигурации или проект EDT (можно несколько);
                        для XML/EDT генерируется и кешируется рядом
  --compat              мягкие проверки (обычный 1С-код)
`;
}

/**
 * Собрать тексты деклараций из аргументов `--decls`. Путь может быть
 * готовым `.tsl`, XML-выгрузкой конфигуратора или проектом EDT.
 */
export function loadDecls(args: string[]): { texts: string[]; sources: DeclsSource[]; paths: string[] } {
  const texts: string[] = [];
  const sources: DeclsSource[] = [];
  // Пути к текстам деклараций — для кеша разбора в LSP.
  const paths: string[] = [];
  for (const path of args) {
    const source = detectDeclsSource(path);
    if (!source) {
      process.stderr.write(`tsl lsp: не понял декларации: ${path}\n`);
      continue;
    }
    const cache = source.kind === "tsl" ? undefined : join(path, ".decls.generated.tsl");
    const text = loadDeclsText(source, cache);
    if (text) {
      texts.push(text);
      sources.push(source);
      paths.push(source.kind === "tsl" ? source.path : cache ?? "");
    }
  }
  return { texts, sources, paths };
}

function main(): number {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    process.stdout.write(usage());
    return 0;
  }
  const strict = argv.includes("--strict");
  const compat = argv.includes("--compat");
  const decls: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--decls") {
      const v = argv[++i];
      if (v) decls.push(v);
    } else if (a.startsWith("--decls=")) {
      decls.push(a.slice("--decls=".length));
    }
  }

  const { texts, paths } = loadDecls(decls);
  // Модель запросов строится лениво: на старте LSP (и при каждом изменении
  // документа) большой `decls.tsl` — это секунды, а нужна она только для
  // hover/действий по литералам "ВЫБРАТЬ". Проверка типов её не требует.
  let model: ReturnType<typeof buildMetadataModel> | null | undefined;
  const queryColumns =
    texts.length > 0
      ? (text: string) => {
          if (model === undefined) model = buildMetadataModel({ texts });
          return model ? parseQuery(text, model) : { columns: [] };
        }
      : undefined;

  const conn = new StdioConnection(process.stdin, process.stdout);
  const server = new TypedBslServer(conn, { strict, compat, decls: texts, declsPaths: paths, queryColumns });
  server.listen();
  return 0;
}

process.exitCode = main();
