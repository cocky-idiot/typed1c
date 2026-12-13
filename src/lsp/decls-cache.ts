// Кеш разобранных деклараций: `decls.tsl` — ~12 тыс. объявлений, разбор
// ~2 с на каждое открытие редактора, чтение полного AST из JSON — ~1 с.
// Рядом с файлом кладём компактный вид (только объявления типов), чтобы
// старт был десятки-сотни миллисекунд.
//
// Кеш проверяется по размеру и mtime источника: `tsl decls` перезаписывает
// файл — размер/время меняются, кеш устареет.

import { readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import type * as A from "../ast/nodes.js";
import { compactDecls, isCacheActual, restoreDecls } from "./decls-format.js";
import type { CacheHeader, CompactDecls } from "./decls-format.js";

/** Путь кеша для файла деклараций: `<файл>.astcache`. */
export function declsCachePath(declsPath: string): string {
  return `${declsPath}.astcache`;
}

/** Кеш актуален, если совпали версия формата, размер и mtime источника. */
function readCache(cachePath: string, sourcePath: string): CompactDecls | null {
  if (!existsSync(cachePath)) return null;
  try {
    const st = statSync(sourcePath);
    const header = JSON.parse(readFileSync(cachePath, "utf8")) as CacheHeader & CompactDecls;
    if (!isCacheActual(header, st.size, st.mtimeMs)) return null;
    return header;
  } catch {
    return null;
  }
}

/**
 * Разобрать декларации с кешем: свежий кеш — компактный вид (десятки мс),
 * иначе — разбор (`parse`) с записью кеша.
 */
export function parseDeclsFile(
  declsPath: string,
  parse: (file: string, source: string) => { file: A.SourceFile },
): { file: A.SourceFile } {
  const cachePath = declsCachePath(declsPath);
  const cached = readCache(cachePath, declsPath);
  if (cached) return { file: restoreDecls(cached) };
  const source = readFileSync(declsPath, "utf8");
  const file = parse(declsPath, source).file;
  try {
    const st = statSync(declsPath);
    const compact = compactDecls(file);
    const data: CacheHeader & CompactDecls = {
      ...compact,
      size: st.size,
      mtimeMs: Math.trunc(st.mtimeMs),
    };
    writeFileSync(cachePath, JSON.stringify(data), "utf8");
  } catch {
    /* кеш не критичен */
  }
  return { file };
}
