// Сборка деклараций конфигурации для LSP и сборки из «фонового» источника.
//
// Источники (`decls` в `tsl.json`):
//  * XML-выгрузка конфигуратора (`Catalogs/…`) — полный `tsl decls`;
//  * проект EDT (`src/Catalogs/…/*.mdo`) — сейчас только имена объектов и
//    значения перечислений (реквизиты из `.mdo` будут добавлены позже);
//  * готовый `decls.tsl` — используется как есть.
//
// Результат генерируется один раз и кешируется: перегенерируется только при
// изменении исходников новее кеша.

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadObjects, renderDeclarations } from "../tooling/generate.js";
import type { ConfigKind, ObjectDecl } from "../tooling/generate.js";

export interface DeclsSource {
  /** `xml` — выгрузка конфигуратора, `edt` — проект EDT, `tsl` — готовый `.tsl`. */
  kind: "xml" | "edt" | "tsl";
  path: string;
}

const XML_KINDS: ConfigKind[] = [
  "Catalogs",
  "Documents",
  "ExchangePlans",
  "ChartOfCharacteristicTypes",
  "Enums",
  "AccumulationRegisters",
  "InformationRegisters",
];

/** Определить вид источника по содержимому каталога/файла. */
export function detectDeclsSource(path: string): DeclsSource | null {
  const full = resolve(path);
  if (!existsSync(full)) return null;
  const st = statSync(full);
  if (st.isFile()) return { kind: "tsl", path: full };
  if (existsSync(join(full, "Catalogs"))) return { kind: "xml", path: full };
  if (existsSync(join(full, "src", "Catalogs"))) return { kind: "edt", path: full };
  return null;
}

/**
 * Текст деклараций. Готовый `.tsl` читается как есть; XML/EDT-источники
 * генерируются (с кешем `cachePath`) — заново, только если исходники новее.
 */
export function loadDeclsText(source: DeclsSource, cachePath?: string): string | null {
  if (source.kind === "tsl") return readFileSync(source.path, "utf8");
  if (cachePath && existsSync(cachePath) && isFresh(cachePath, source.path)) {
    return readFileSync(cachePath, "utf8");
  }
  const text = source.kind === "xml" ? fromConfigatorXml(source.path) : fromEdtProject(source.path);
  if (cachePath) writeFileSync(cachePath, text, "utf8");
  return text;
}

/** Кеш не старше самого свежего файла исходников (глубина — 3 уровня). */
function isFresh(cachePath: string, sourcePath: string): boolean {
  const cacheTime = statSync(cachePath).mtimeMs;
  let newest = 0;
  const walk = (dir: string, depth: number): void => {
    if (depth > 3) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const full = join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(full, depth + 1);
      else newest = Math.max(newest, st.mtimeMs);
    }
  };
  walk(sourcePath, 0);
  return cacheTime >= newest;
}

function fromConfigatorXml(configDir: string): string {
  const objects = loadObjects({ configDir, kinds: XML_KINDS });
  return renderDeclarations(objects, { managerAliases: true, notes: true });
}

/**
 * Минимум для EDT-проекта: имена справочников/документов/перечислений и
 * значения перечислений (реквизиты в `.mdo` — следующий этап).
 */
function fromEdtProject(projectDir: string): string {
  const src = join(projectDir, "src");
  const objects: ObjectDecl[] = [];
  const kinds: { dir: string; kind: string }[] = [
    { dir: "Catalogs", kind: "Catalogs" },
    { dir: "Documents", kind: "Documents" },
    { dir: "Enums", kind: "Enums" },
    { dir: "AccumulationRegisters", kind: "AccumulationRegisters" },
    { dir: "InformationRegisters", kind: "InformationRegisters" },
  ];
  for (const { dir, kind } of kinds) {
    const dirPath = join(src, dir);
    if (!existsSync(dirPath)) continue;
    for (const name of readdirSync(dirPath)) {
      const mdoPath = join(dirPath, name, `${name}.mdo`);
      if (!existsSync(mdoPath)) continue;
      const mdo = readFileSync(mdoPath, "utf8");
      const enumValues =
        kind === "Enums" ? [...mdo.matchAll(/<enumValue>([^<]+)<\/enumValue>/g)].map((m) => m[1]!.trim()) : [];
      objects.push({
        name,
        kind,
        synonyms: { ru: name, en: name },
        // Без реквизитов структура-ссылка не нужна, а наличие `Наименование`
        // хотя бы для справочников — типичный код (`Ссылка.Наименование`).
        attributes: kind === "Catalogs" ? [{ name: "Наименование", type: { kind: "primitive", type: "Строка" }, tabularParts: [] }] : [],
        enumValues,
        tabularSections: [],
        managerModulePath: null,
        routines: [],
        parameterStructs: [],
      });
    }
  }
  return renderDeclarations(objects, { managerAliases: true, notes: true });
}
