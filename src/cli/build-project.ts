// Инфраструктура «tsl-проекта» вокруг EDT-проекта обработки/расширения.
//
// Раскладка зеркальная: `src/tsl/<путь>.tsl` → `src/<путь>.bsl`.
// Вид модуля (объект/форма/общий) определяется путём — `.mdo`, `Form.form`,
// `CommonModules/<Имя>/Module.bsl` — и специально не угадывается.

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { compile } from "../compile.js";
import type { CompileResult } from "../compile.js";
import type { Diagnostic } from "../diagnostics.js";
import { markGenerated, stripGenerated } from "./generated.js";

export interface TslProject {
  /** Корень проекта EDT (каталог с `src/`). */
  root: string;
  /** Каталог исходников `.tsl` внутри проекта (по умолчанию `src/tsl`). */
  tslDir: string;
  /** Декларации `tsl decls` (пути); пусто — без типов конфигурации. */
  decls: string[];
  /** Режим проверки: `compat` проходит обычный 1С-код мягко. */
  compat: boolean;
  strict: boolean;
}

/**
 * Прочитать `tsl.json` проекта (если есть). Поля:
 *  `{ "tslDir": "src/tsl", "decls": ["decls.tsl"], "compat": true }`
 */
/**
 * Найти корень проекта от произвольного файла/каталога: ближайший вверх
 * каталог с `tsl.json`; иначе — каталог с `src/`; иначе сам путь.
 */
export function findProjectRoot(start: string): string {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, "tsl.json"))) return dir;
    const parent = resolve(dir, "..");
    if (parent === dir) return resolve(start);
    dir = parent;
  }
}

export function loadProject(start: string): TslProject {
  // Корень: ближайший `tsl.json`; если его нет — от каталога, содержащего `src`.
  let base = resolve(start);
  if (existsSync(base) && statSync(base).isFile()) base = resolve(base, "..");
  let root = base;
  let viaConfig = false;
  for (;;) {
    if (existsSync(join(root, "tsl.json"))) {
      viaConfig = true;
      break;
    }
    const parent = resolve(root, "..");
    if (parent === root) break;
    root = parent;
  }
  if (!viaConfig) {
    root = base;
    for (;;) {
      if (existsSync(join(root, "src"))) break;
      const parent = resolve(root, "..");
      if (parent === root) {
        root = base;
        break;
      }
      root = parent;
    }
  }
  const file = join(root, "tsl.json");
  const project: TslProject = {
    root,
    tslDir: resolve(root, "src", "tsl"),
    decls: [],
    compat: true,
    strict: false,
  };
  if (!existsSync(file)) return project;
  const raw = JSON.parse(readFileSync(file, "utf8")) as {
    tslDir?: string;
    decls?: string | string[];
    compat?: boolean;
    strict?: boolean;
  };
  if (raw.tslDir) project.tslDir = resolve(root, raw.tslDir);
  const decls = raw.decls === undefined ? [] : Array.isArray(raw.decls) ? raw.decls : [raw.decls];
  project.decls = decls.map((d) => resolve(root, d));
  if (raw.compat !== undefined) project.compat = raw.compat;
  if (raw.strict !== undefined) project.strict = raw.strict;
  return project;
}

/** Все `.tsl` под `tslDir` (рекурсивно, без `node_modules`). */
export function findTsl(tslDir: string): string[] {
  if (!existsSync(tslDir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(tslDir)) {
    const full = join(tslDir, name);
    if (name === "node_modules" || name.startsWith(".")) continue;
    if (statSync(full).isDirectory()) out.push(...findTsl(full));
    else if (name.endsWith(".tsl")) out.push(full);
  }
  return out.sort();
}

/** `src/tsl/.../Module.tsl` → `src/.../Module.bsl`. */
export function targetOf(project: TslProject, tslFile: string): string {
  const rel = relative(project.tslDir, tslFile).split(sep).join("/").replace(/\.tsl$/, ".bsl");
  // `Forms/<Форма>/Module.tsl` → `Forms/<Форма>/Module.bsl` (файл в каталоге
  // формы), а не `…/Module.bsl/…` — так лежит в проекте EDT.
  return join(project.root, "src", rel);
}

/** `src/.../Module.bsl` → `src/tsl/.../Module.tsl` (зеркально). */
export function mirrorOf(project: TslProject, bslFile: string): string {
  const rel = relative(join(project.root, "src"), bslFile).split(sep).join("/").replace(/\.bsl$/, ".tsl");
  return join(project.tslDir, rel);
}

/** Вид модуля по пути в `src/` (для отчёта; на сборку не влияет). */
export function moduleKind(bslFile: string): string {
  const p = bslFile.split(sep).join("/");
  if (p.includes("/CommonModules/")) return "общий модуль";
  if (p.includes("/Forms/")) return "модуль формы";
  if (p.includes("/ObjectModule.bsl")) return "модуль объекта";
  if (p.includes("/ManagerModule.bsl")) return "модуль менеджера";
  if (p.includes("/CommandModule.bsl")) return "модуль команды";
  if (p.includes("/RecordSetModule.bsl")) return "модуль набора записей";
  if (p.includes("/ValueManagerModule.bsl")) return "модуль менеджера значений";
  return "модуль";
}

export type BuildStatus = "written" | "unchanged" | "blocked" | "error";

export interface BuildOutcome {
  tsl: string;
  bsl: string;
  kind: string;
  status: BuildStatus;
  diagnostics: Diagnostic[];
  /** Почему `blocked`: файл-цель существует без маркера (не захвачен). */
  reason?: string;
}

export interface BuildOptions {
  /** Что делать с `.bsl` без маркера: не трогать (`blocked`) или захватить. */
  force?: boolean;
  /** Не писать `*.bsl.map.json` рядом с результатом. */
  lineMap?: boolean;
  /** Файл, создан (а не перезаписан) сборкой. */
  dry?: boolean;
}

/** Собрать один `.tsl` в зеркальный `.bsl`. */
export function buildModule(project: TslProject, tslFile: string, options: BuildOptions = {}): BuildOutcome {
  const bsl = targetOf(project, tslFile);
  const source = readFileSync(tslFile, "utf8");
  const decls = readDecls(project);
  const result: CompileResult = compile(source, {
    file: relative(project.root, tslFile),
    compat: project.compat,
    strict: project.strict,
    // Декларации — фон проекта: их предупреждения не относятся к модулю.
    returnCheck: "off",
    decls,
  });
  const kind = moduleKind(bsl);
  // Диагностики только по модулю (не по декларациям `tsl decls`).
  const diagnostics = result.diagnostics.filter((d) => !d.span.file.startsWith("<decls"));
  if (result.hasErrors) {
    return { tsl: tslFile, bsl, kind, status: "error", diagnostics };
  }
  const target = existsSync(bsl) ? readFileSync(bsl, "utf8") : null;
  if (target !== null && !isManaged(target) && !options.force) {
    return {
      tsl: tslFile,
      bsl,
      kind,
      status: "blocked",
      diagnostics,
      reason: "существующий .bsl написан руками (нет маркера tsl)",
    };
  }
  const generated = markGenerated(result.bsl);
  if (target === generated) return { tsl: tslFile, bsl, kind, status: "unchanged", diagnostics };
  if (!options.dry) {
    mkdirSync(dirname(bsl), { recursive: true });
    writeFileSync(bsl, generated, "utf8");
    if (options.lineMap !== false) {
      writeFileSync(bsl + ".map.json", JSON.stringify(result.lineMap, null, 2) + "\n", "utf8");
    }
  }
  return { tsl: tslFile, bsl, kind, status: "written", diagnostics };
}

/** Собрать весь проект: все `.tsl` из `tslDir`. */
export function buildProject(project: TslProject, options: BuildOptions = {}): BuildOutcome[] {
  return findTsl(project.tslDir).map((tsl) => buildModule(project, tsl, options));
}

/**
 * Захват модуля: копирует `src/.../Module.bsl` в зеркальный
 * `src/tsl/.../Module.tsl` и ставит маркер в `.bsl`. `.tsl` пишется как есть —
 * это уже валидный `.tsl` (надмножество), типы добавляются постепенно.
 */
export function adopt(project: TslProject, bslFile: string): { tsl: string; bsl: string } {
  const text = readFileSync(bslFile, "utf8");
  const body = stripGenerated(text);
  const tslFile = mirrorOf(project, bslFile);
  if (existsSync(tslFile)) {
    throw new Error(`Уже захвачен: ${relative(project.root, tslFile)}`);
  }
  mkdirSync(dirname(tslFile), { recursive: true });
  writeFileSync(tslFile, body, "utf8");
  writeFileSync(bslFile, markGenerated(body), "utf8");
  return { tsl: tslFile, bsl: bslFile };
}

function isManaged(text: string): boolean {
  return stripGenerated(text) !== text.replace(/^\uFEFF/, "");
}

function readDecls(project: TslProject): string | undefined {
  if (project.decls.length === 0) return undefined;
  return project.decls.map((f) => readFileSync(f, "utf8")).join("\n");
}
