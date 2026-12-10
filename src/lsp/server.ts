// LSP server for Typed BSL.
//
// Features:
//   * diagnostics on open/save: syntax errors from the parser and type errors
//     from the checker, mapped to the source spans;
//   * hover: inferred type of the identifier under the cursor;
//   * definition: jump to the declaration of an identifier within the file.
//
// The server is transport-agnostic and works over stdio. It keeps a document
// store keyed by URI and re-checks a document on change (debounce handled by
// the client; the server responds to didChange synchronously).

import { parse } from "../parser/parser.js";
import type * as A from "../ast/nodes.js";
import type { Span } from "../ast/span.js";
import { DiagnosticBag } from "../diagnostics.js";
import { check } from "../checker/checker.js";
import { inferTypeAt } from "./infer.js";
import type { Connection, JsonRpcRequest, JsonRpcNotification, JsonRpcResponse } from "./connection.js";

export interface ServerOptions {
  strict: boolean;
}

interface Document {
  uri: string;
  text: string;
  version: number;
}

interface LspPosition {
  line: number;
  character: number;
}

interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

const URI_SCHEME = "file:" as const;

export class TypedBslServer {
  private readonly docs = new Map<string, Document>();

  constructor(
    private readonly conn: Connection,
    private readonly options: ServerOptions = { strict: false },
  ) {}

  listen(): void {
    this.conn.onMessage((msg) => this.dispatch(msg));
    this.conn.listen();
  }

  private dispatch(msg: JsonRpcRequest | JsonRpcNotification): void {
    const id = "id" in msg ? msg.id : undefined;
    const isRequest = id !== undefined;
    try {
      switch (msg.method) {
        case "initialize":
          this.reply(id, {
            capabilities: {
              textDocumentSync: 1, // full
              hoverProvider: true,
              definitionProvider: true,
            },
            serverInfo: { name: "typed-bsl", version: "0.1.0" },
          });
          return;
        case "initialized":
        case "$/cancelRequest":
          return;
        case "shutdown":
          this.reply(id, null);
          return;
        case "exit":
          process.exit(0);
          return;
        case "textDocument/didOpen":
          this.didOpen(msg.params);
          return;
        case "textDocument/didChange":
          this.didChange(msg.params);
          return;
        case "textDocument/didSave":
          this.didSave(msg.params);
          return;
        case "textDocument/didClose":
          this.didClose(msg.params);
          return;
        case "textDocument/hover":
          this.reply(id, this.hover(msg.params));
          return;
        case "textDocument/definition":
          this.reply(id, this.definition(msg.params));
          return;
        default:
          if (isRequest) this.fail(id, -32601, `Unsupported method: ${msg.method}`);
      }
    } catch (e) {
      if (isRequest) this.fail(id, -32603, e instanceof Error ? e.message : String(e));
    }
  }

  // ===== document sync =====

  private didOpen(params: unknown): void {
    const p = params as { textDocument: { uri: string; text: string; version: number } };
    this.docs.set(p.textDocument.uri, {
      uri: p.textDocument.uri,
      text: p.textDocument.text,
      version: p.textDocument.version,
    });
    this.publishDiagnostics(p.textDocument.uri);
  }

  private didChange(params: unknown): void {
    const p = params as {
      textDocument: { uri: string; version: number };
      contentChanges: { text: string }[];
    };
    const doc = this.docs.get(p.textDocument.uri);
    if (!doc) return;
    const last = p.contentChanges[p.contentChanges.length - 1];
    if (last) doc.text = last.text;
    doc.version = p.textDocument.version;
    this.publishDiagnostics(doc.uri);
  }

  private didSave(params: unknown): void {
    const p = params as { textDocument: { uri: string } };
    this.publishDiagnostics(p.textDocument.uri);
  }

  private didClose(params: unknown): void {
    const p = params as { textDocument: { uri: string } };
    this.docs.delete(p.textDocument.uri);
    this.conn.send({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: { uri: p.textDocument.uri, diagnostics: [] },
    });
  }

  // ===== diagnostics =====

  private checkDocument(uri: string): { file: A.SourceFile; bag: DiagnosticBag } | null {
    const doc = this.docs.get(uri);
    if (!doc) return null;
    const path = uriToPath(uri);
    const { file, diagnostics } = parse(path, doc.text);
    if (!diagnostics.hasErrors) check(file, { strict: this.options.strict }, diagnostics);
    return { file, bag: diagnostics };
  }

  private publishDiagnostics(uri: string): void {
    const res = this.checkDocument(uri);
    if (!res) return;
    const diagnostics = res.bag.items.map((d) => ({
      range: spanToRange(d.span),
      severity: d.severity === "error" ? 1 : d.severity === "warning" ? 2 : 3,
      code: d.code,
      source: "typed-bsl",
      message: d.message,
    }));
    this.conn.send({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: { uri, diagnostics },
    });
  }

  // ===== hover =====

  private hover(params: unknown): unknown {
    const p = params as { textDocument: { uri: string }; position: LspPosition };
    const res = this.checkDocument(p.textDocument.uri);
    if (!res) return null;
    const offset = positionToOffset(this.docs.get(p.textDocument.uri)!.text, p.position);
    const info = inferTypeAt(res.file, offset);
    if (!info) return null;
    return {
      contents: { kind: "markdown", value: `**${info.name}**: \`${info.type}\`` },
      range: spanToRange(info.span),
    };
  }

  // ===== definition =====

  private definition(params: unknown): unknown {
    const p = params as { textDocument: { uri: string }; position: LspPosition };
    const res = this.checkDocument(p.textDocument.uri);
    const doc = this.docs.get(p.textDocument.uri);
    if (!res || !doc) return null;
    const offset = positionToOffset(doc.text, p.position);
    const name = identifierAt(doc.text, offset);
    if (!name) return null;
    const decl = findDeclaration(res.file, name);
    if (!decl) return null;
    return { uri: p.textDocument.uri, range: spanToRange(decl) };
  }

  // ===== helpers =====

  private reply(id: number | string | undefined, result: unknown): void {
    if (id === undefined) return;
    this.conn.send({ jsonrpc: "2.0", id, result } as JsonRpcResponse);
  }

  private fail(id: number | string, code: number, message: string): void {
    this.conn.send({ jsonrpc: "2.0", id, error: { code, message } });
  }
}

function uriToPath(uri: string): string {
  if (!uri.startsWith(URI_SCHEME)) return uri;
  let p = uri.slice("file://".length);
  try {
    p = decodeURIComponent(p);
  } catch {
    /* keep raw */
  }
  return p;
}

function spanToRange(span: Span): LspRange {
  return {
    start: { line: span.start.line - 1, character: span.start.column - 1 },
    end: { line: span.end.line - 1, character: span.end.column - 1 },
  };
}

/** Convert an LSP position (0-based) to an absolute offset. */
export function positionToOffset(text: string, pos: LspPosition): number {
  let line = 0;
  let offset = 0;
  while (line < pos.line) {
    const nl = text.indexOf("\n", offset);
    if (nl < 0) return text.length;
    offset = nl + 1;
    line++;
  }
  return Math.min(offset + pos.character, text.length);
}

/** Identifier at/near the offset (letters/digits/underscore). */
export function identifierAt(text: string, offset: number): string | null {
  const isIdent = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}_]/u.test(c);
  let start = offset;
  while (start > 0 && isIdent(text[start - 1])) start--;
  let end = offset;
  while (end < text.length && isIdent(text[end])) end++;
  return start < end ? text.slice(start, end) : null;
}

function findDeclaration(file: A.SourceFile, name: string): Span | null {
  const key = name.toLowerCase();
  let found: Span | null = null;
  const visit = (node: unknown): void => {
    if (found || !node || typeof node !== "object") return;
    const n = node as Record<string, unknown>;
    const kind = n["kind"];
    if (kind === "FunctionDecl" || kind === "ProcedureDecl") {
      if (typeof n["name"] === "string" && (n["name"] as string).toLowerCase() === key) {
        found = n["span"] as Span;
        return;
      }
    }
    if (kind === "VarDeclStatement" || kind === "Param") {
      if (typeof n["name"] === "string" && (n["name"] as string).toLowerCase() === key) {
        found = n["span"] as Span;
        return;
      }
    }
    if (kind === "LegacyVarDecl" && Array.isArray(n["names"])) {
      if ((n["names"] as string[]).some((x) => x.toLowerCase() === key)) {
        found = n["span"] as Span;
        return;
      }
    }
    for (const value of Object.values(n)) {
      if (Array.isArray(value)) for (const v of value) visit(v);
      else if (value && typeof value === "object") visit(value);
    }
  };
  visit(file);
  return found;
}
