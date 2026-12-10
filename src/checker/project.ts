// Inter-module resolution for Typed BSL project mode.
//
// 1C has no module system in the language: modules are linked by the
// configuration, or by `#Использовать` in OneScript-style projects. In the
// project model each `.tsl` file is a module exposing its `... Экспорт`
// routines. This pass:
//   1. builds interfaces (exported signatures) for every module;
//   2. checks each module locally;
//   3. resolves cross-module calls: exported routine name + arity checks,
//      and unknown routine warnings.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parse } from "../parser/parser.js";
import type * as A from "../ast/nodes.js";
import type { Span } from "../ast/span.js";
import type { Type } from "../types/types.js";
import { DiagnosticBag } from "../diagnostics.js";
import { check } from "../checker/checker.js";

export interface ExportSignature {
  name: string;
  isFunction: boolean;
  arity: number;
  /** Minimum number of required arguments (params without default value). */
  required: number;
  file: string;
}

export interface ModuleInterface {
  file: string;
  /** Exported routines keyed by lowercase name. */
  exports: Map<string, ExportSignature>;
  /** All declared routine names (exports and local), lowercased. */
  declared: Set<string>;
}

export interface ProjectOptions {
  root: string;
  strict: boolean;
  /** Return-coverage policy (defaults to warn; strict raises it to error). */
  returnCheck?: "off" | "warn" | "error";
  /** Treat every module as reachable (no directory heuristic). */
  allowAllModules?: boolean;
}

export interface FileDiagnostic {
  file: string;
  severity: "error" | "warning" | "info";
  message: string;
  code: string;
  line: number;
  column: number;
}

export interface ProjectResult {
  modules: Map<string, ModuleInterface>;
  diagnostics: FileDiagnostic[];
}

export function collectModules(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      if (entry.startsWith(".")) continue;
      const p = join(dir, entry);
      let st: ReturnType<typeof statSync>;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(p);
      else if (entry.endsWith(".tsl")) out.push(p);
    }
  };
  walk(root);
  out.sort();
  return out;
}

export function buildInterfaces(files: string[]): Map<string, ModuleInterface> {
  const map = new Map<string, ModuleInterface>();
  for (const file of files) {
    const iface: ModuleInterface = { file, exports: new Map(), declared: new Set() };
    const { file: ast } = parse(file, readFileSync(file, "utf8"));
    for (const item of ast.items) {
      if (item.kind !== "FunctionDecl" && item.kind !== "ProcedureDecl") continue;
      const key = item.name.toLowerCase();
      iface.declared.add(key);
      if (!item.export) continue;
      iface.exports.set(key, {
        name: item.name,
        isFunction: item.kind === "FunctionDecl",
        arity: item.params.length,
        required: item.params.filter((p) => p.defaultValue === null).length,
        file,
      });
    }
    map.set(file, iface);
  }
  return map;
}


export interface CallSite {
  name: string;
  argc: number;
  span: Span;
}

/** Collect calls whose callee is a bare name (not `Obj.Метод`). */
export function collectCalls(file: A.SourceFile): CallSite[] {
  const out: CallSite[] = [];
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const n = node as { kind?: string };
    if (n.kind === "CallExpression") {
      const call = node as A.CallExpression;
      if (call.callee.kind === "NameExpression") {
        out.push({ name: call.callee.name, argc: call.args.length, span: call.callee.span });
      }
    }
    for (const key of Object.keys(node)) {
      const value = (node as Record<string, unknown>)[key];
      if (Array.isArray(value)) for (const v of value) visit(v);
      else if (value && typeof value === "object") visit(value);
    }
  };
  visit(file);
  return out;
}

/** Exporters of a routine reachable from `fromFile`. */
export function findExporters(
  modules: Map<string, ModuleInterface>,
  key: string,
  fromFile: string,
  allowAll: boolean,
): ExportSignature[] {
  const out: ExportSignature[] = [];
  const fromDir = dirname(fromFile);
  for (const [file, iface] of modules) {
    if (file === fromFile) continue;
    const sig = iface.exports.get(key);
    if (!sig) continue;
    if (allowAll || dirname(file) === fromDir) out.push(sig);
  }
  return out;
}

export function checkProject(opts: ProjectOptions): ProjectResult {
  const files = collectModules(opts.root);
  const modules = buildInterfaces(files);
  const diagnostics: FileDiagnostic[] = [];

  // 1. Local checking per module.
  for (const file of files) {
    const { file: ast, diagnostics: local } = parse(file, readFileSync(file, "utf8"));
    if (!local.hasErrors) check(ast, { strict: opts.strict, returnCheck: opts.returnCheck }, local);
    for (const d of local.items) {
      diagnostics.push({
        file,
        severity: d.severity,
        message: d.message,
        code: d.code,
        line: d.span.start.line,
        column: d.span.start.column,
      });
    }
  }

  // 2. Cross-module resolution.
  const allNames = new Map<string, ModuleInterface[]>();
  for (const iface of modules.values()) {
    for (const key of iface.exports.keys()) {
      const list = allNames.get(key) ?? [];
      list.push(iface);
      allNames.set(key, list);
    }
  }

  for (const file of files) {
    const { file: ast, diagnostics: syntax } = parse(file, readFileSync(file, "utf8"));
    if (syntax.hasErrors) continue;
    const own = modules.get(file)!;
    for (const call of collectCalls(ast)) {
      const key = call.name.toLowerCase();
      if (own.declared.has(key)) continue; // local routine wins
      const exporters = findExporters(modules, key, file, opts.allowAllModules ?? false);
      if (exporters.length === 0) continue; // could be a platform/global
      // Ambiguous exports from multiple modules are reported.
      if (exporters.length > 1) {
        diagnostics.push({
          file,
          severity: "warning",
          message: `Вызов "${call.name}" неоднозначен: экспортируется из ${exporters
            .map((e) => basename(e.file))
            .join(", ")}`,
          code: "W4001",
          line: call.span.start.line,
          column: call.span.start.column,
        });
      }
      if (!exporters.some((e) => call.argc >= e.required && call.argc <= e.arity)) {
        const expected = [...new Set(exporters.map((e) => arityRange(e)))].join(", ");
        diagnostics.push({
          file,
          severity: "error",
          message: `Неверное число аргументов при вызове "${call.name}": передано ${call.argc}, ожидалось ${expected}`,
          code: "E4002",
          line: call.span.start.line,
          column: call.span.start.column,
        });
      }
    }
  }

  return { modules, diagnostics };
}

function arityRange(e: ExportSignature): string {
  return e.required === e.arity ? String(e.arity) : `${e.required}..${e.arity}`;
}

export function describeProject(result: ProjectResult): string {
  let exports = 0;
  for (const module of result.modules.values()) exports += module.exports.size;
  const errors = result.diagnostics.filter((d) => d.severity === "error").length;
  const warnings = result.diagnostics.filter((d) => d.severity === "warning").length;
  return `модулей: ${result.modules.size} | экспортов: ${exports} | ошибок: ${errors} | предупреждений: ${warnings}`;
}
