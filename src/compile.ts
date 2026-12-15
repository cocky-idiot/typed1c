// Single-call compilation API shared by the CLI and the browser playground.
//
// Pure over strings: no Node APIs, so it bundles for the browser as-is.

import { parse } from "./parser/parser.js";
import { check } from "./checker/checker.js";
import type { CheckOptions } from "./checker/checker.js";
import { emit } from "./codegen/emitter.js";
import { DiagnosticBag } from "./diagnostics.js";
import type { Diagnostic } from "./diagnostics.js";
import type { LineMapEntry } from "./codegen/emitter.js";
import type { SourceFile } from "./ast/nodes.js";

export interface CompileOptions {
  /** File name used in diagnostic spans (default `<playground>`). */
  file?: string;
  strict?: boolean;
  /** Return-coverage policy; defaults to `warn` (or `error` under strict). */
  returnCheck?: "off" | "warn" | "error";
  /**
   * Разбор текста запроса в колонки с типами (по декларациям метаданных).
   * Если задан, проверяются поля выборок `"ВЫБРАТЬ …"` (Playground, LSP).
   */
  queryColumns?: CheckOptions["queryColumns"];
  /** Режим совместимости с обычным 1С до 8.3.9 (мягкие проверки). */
  compat?: boolean;
  /**
   * Декларации из `tsl decls` (`СправочникСсылка.X`, перечисления, реквизиты
   * конфигурации). Проверяются вместе с модулем, в вывод не попадают.
   */
  decls?: string | string[];
  /** Перевод строки в `.bsl`: `\n` (по умолчанию) или `\r\n` (как в исходнике на Windows). */
  eol?: "\n" | "\r\n";
}

export interface CompileResult {
  /** Generated `.bsl` (empty when there are errors). */
  bsl: string;
  /** Source→BSL line map. */
  lineMap: LineMapEntry[];
  diagnostics: Diagnostic[];
  hasErrors: boolean;
}

/**
 * Parse, type-check and emit a `.tsl` source.
 *
 * Type checking only runs when parsing succeeds; the output is emitted only
 * when there are no errors, so the playground can show either errors or the
 * generated code with a consistent contract.
 */
export function compile(source: string, options: CompileOptions = {}): CompileResult {
  const file = options.file ?? "<playground>";
  const { file: ast, diagnostics } = parse(file, source);
  if (!diagnostics.hasErrors) {
    check(
      mergeDecls(ast, options.decls),
      {
        strict: options.strict ?? false,
        returnCheck: options.returnCheck,
        queryColumns: options.queryColumns,
        compat: options.compat,
      },
      diagnostics,
    );
  }

  const hasErrors = diagnostics.hasErrors;
  const result: CompileResult = {
    bsl: "",
    lineMap: [],
    diagnostics: [...diagnostics.items],
    hasErrors,
  };

  if (!hasErrors) {
    const emitted = emit(ast, { eol: options.eol ?? (source.includes("\r\n") ? "\r\n" : "\n") });
    result.bsl = emitted.bsl;
    result.lineMap = emitted.lineMap;
  }
  return result;
}

export { DiagnosticBag };

/**
 * Декларации `tsl decls` впереди модуля: один проход проверки видит и типы
 * конфигурации, и код. Эмитится только сам модуль (декларации — типы).
 */
function mergeDecls(ast: SourceFile, decls: string | string[] | undefined): SourceFile {
  if (!decls) return ast;
  const texts = Array.isArray(decls) ? decls : [decls];
  const items: SourceFile["items"] = [];
  for (const text of texts) items.push(...parse("<decls>", text).file.items);
  return { kind: "SourceFile", file: ast.file, items: [...items, ...ast.items], span: ast.span };
}
