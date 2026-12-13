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
import { Checker } from "../checker/checker.js";
import { parse as parseSource } from "../parser/parser.js";
import { inferTypeAt } from "./infer.js";
import { queryTypeDeclarations } from "./query-types.js";
import { collectObservations, typeAtOffset } from "./type-at-offset.js";
import type { ColumnType } from "../tooling/query.js";
import type { Connection, JsonRpcRequest, JsonRpcNotification, JsonRpcResponse } from "./connection.js";

export interface ServerOptions {
  strict: boolean;
  /**
   * Разбор текста запроса в колонки с типами (из `tsl queries --decls …`).
   * Если не задан, типы литералов `"ВЫБРАТЬ …"` не выводятся.
   */
  queryColumns?: (text: string) => { columns: { name: string; type: ColumnType }[] };
  /**
   * Тексты деклараций конфигурации (`tsl decls`; собранные генератором из
   * XML или прочитанные из `decls.tsl`). Проверяются впереди модуля —
   * типы метаданных (`СправочникСсылка.X`) доступны в файле.
   */
  decls?: string[];
  /** Мягкие проверки для обычного 1С-кода (как `tsl check --compat`). */
  compat?: boolean;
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
    if (process.env.LSPDBG) process.stderr.write(`LSP <- ${msg.method}\n`);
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
              codeActionProvider: true,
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
        case "textDocument/codeAction":
          this.reply(id, this.codeActions(msg.params));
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

  private checkDocument(uri: string): { file: A.SourceFile; bag: DiagnosticBag; module: string } | null {
    const doc = this.docs.get(uri);
    if (!doc) return null;
    const path = uriToPath(uri);
    const { file, diagnostics } = parse(path, doc.text);
    const module = moduleNameOf(path);
    if (!diagnostics.hasErrors) {
      // Декларации конфигурации (в т.ч. собранные генератором из XML) —
      // фон: типы метаданных доступны, их диагностика не показывается.
      let checked = file;
      if (this.options.decls && this.options.decls.length > 0 && !isDeclsPath(path)) {
        const items: A.SourceFile["items"] = [];
        for (const text of this.options.decls) items.push(...parseSource("<decls>", text).file.items);
        checked = { kind: "SourceFile", file: path, items: [...items, ...file.items], span: file.span };
      }
      new Checker(diagnostics, {
        strict: this.options.strict,
        compat: this.options.compat,
        returnCheck: "off",
        moduleName: module,
        queryColumns: this.options.queryColumns,
      }).checkModule(checked);
    }
    return { file, bag: diagnostics, module };
  }

  /** Чекер модуля с подключённым разбором запросов (для hover и действий). */
  private queryChecker(module: string): Checker | null {
    if (!this.options.queryColumns) return null;
    return new Checker(new DiagnosticBag(), {
      strict: this.options.strict,
      moduleName: module,
      queryColumns: this.options.queryColumns,
    });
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
    const doc = this.docs.get(p.textDocument.uri);
    if (!res || !doc) return null;
    const offset = positionToOffset(doc.text, p.position);
    // Сначала типы, выведенные чекером (выборка/результат запроса, поля
    // колонок) — они точнее, чем статический разбор имён.
    const hint = this.queryTypeHint(res, doc.text, offset);
    if (hint) {
      const name = identifierAt(doc.text, offset);
      return {
        contents: { kind: "markdown", value: `**${name ?? hint.text}**: \`${hint.type}\`` },
        range: spanToRange(hint.span),
      };
    }
    const info = inferTypeAt(res.file, offset);
    if (!info) return null;
    return {
      contents: { kind: "markdown", value: `**${info.name}**: \`${info.type}\`` },
      range: spanToRange(info.span),
    };
  }

  /** Тип под курсором с учётом выведенных колонок запросов. */
  private queryTypeHint(
    res: { file: A.SourceFile; module: string },
    source: string,
    offset: number,
  ): ReturnType<typeof typeAtOffset> {
    const qc = this.options.queryColumns;
    if (!qc) return null;
    const observations = collectObservations(res.file, {
      strict: this.options.strict,
      moduleName: res.module,
      queryColumns: qc,
    });
    return typeAtOffset(source, observations, offset);
  }

  // ===== code actions: типы запросов =====

  private codeActions(params: unknown): unknown {
    const p = params as { textDocument: { uri: string } };
    if (!this.options.queryColumns) return [];
    const res = this.checkDocument(p.textDocument.uri);
    const doc = this.docs.get(p.textDocument.uri);
    if (!res || !doc) return [];
    const checker = this.queryChecker(res.module);
    if (!checker) return [];
    const queries = checker.scanQueries(res.file);
    if (queries.length === 0) return [];
    // Уже объявленные псевдонимы типов — не дублируем.
    const existing = new Set<string>();
    for (const item of res.file.items) {
      if (item.kind === "TypeAliasDecl") existing.add(item.name.toLowerCase());
    }
    const edits = queryTypeDeclarations(queries, moduleNameOf(uriToPath(p.textDocument.uri)), existing);
    return edits.map((e) => ({
      title: e.title,
      kind: "quickfix",
      edit: {
        changes: {
          [p.textDocument.uri]: [
            {
              range: {
                start: { line: e.line, character: e.character },
                end: { line: e.line, character: e.character },
              },
              newText: e.text,
            },
          ],
        },
      },
    }));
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

/** Имя модуля для меток запросов: последний сегмент пути без расширения. */
/** Файл сам — декларации (не модуль): его ошибки не показываем. */
function isDeclsPath(path: string): boolean {
  return /(^|[\\/])decls\.tsl$/i.test(path);
}

function moduleNameOf(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.[^.]+$/, "");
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
