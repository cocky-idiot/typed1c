// `tsl lsp` — Language Server Protocol server over stdio.

import { TypedBslServer } from "../lsp/server.js";
import { StdioConnection } from "../lsp/connection.js";

function usage(): string {
  return `tsl lsp — Language Server для Typed BSL (.tsl) по stdio

Используется редакторами (VS Code и др.) через JSON-RPC 2.0 с framing
Content-Length. Аргументы:
  --strict   строгий режим проверки при публикации диагностик
`;
}

function main(): number {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    process.stdout.write(usage());
    return 0;
  }
  const strict = argv.includes("--strict");
  const conn = new StdioConnection(process.stdin, process.stdout);
  const server = new TypedBslServer(conn, { strict });
  server.listen();
  return 0;
}

process.exitCode = main();
