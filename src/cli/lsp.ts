// `tsl lsp` — Language Server Protocol server over stdio.

import { TypedBslServer } from "../lsp/server.js";
import { StdioConnection } from "../lsp/connection.js";
import { buildMetadataModel } from "../tooling/query-model.js";
import { parseQuery } from "../tooling/query.js";

function usage(): string {
  return `tsl lsp — Language Server для Typed BSL (.tsl) по stdio

Используется редакторами (VS Code и др.) через JSON-RPC 2.0 с framing
Content-Length. Аргументы:
  --strict              строгий режим проверки при публикации диагностик
  --decls <file.tsl>    декларации из "tsl decls" — тогда для литералов
                        "ВЫБРАТЬ …" выводятся типы колонок: hover по полям
                        выборки, действие «Дописать типы запросов»
`;
}

function main(): number {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    process.stdout.write(usage());
    return 0;
  }
  const strict = argv.includes("--strict");
  const decls: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--decls") {
      const v = argv[++i];
      if (v) decls.push(v);
    } else if (argv[i]!.startsWith("--decls=")) {
      decls.push(argv[i]!.slice("--decls=".length));
    }
  }

  let queryColumns: ((text: string) => { columns: { name: string; type: import("../tooling/query.js").ColumnType }[] }) | undefined;
  if (decls.length > 0) {
    const model = buildMetadataModel(decls);
    queryColumns = (text) => parseQuery(text, model);
  }

  const conn = new StdioConnection(process.stdin, process.stdout);
  const server = new TypedBslServer(conn, { strict, queryColumns });
  server.listen();
  return 0;
}

process.exitCode = main();
