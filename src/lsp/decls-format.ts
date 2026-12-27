// Компактный формат кеша деклараций.
//
// Полный AST читается из JSON ~1 с (24 МБ), а нам для подсказок и типов
// нужны только объявления типов: псевдонимы (`Тип A = …`) и привязки
// (`#1c Путь = Имя`). Псевдонимы ссылаются на примитивы и другие псевдонимы
// по имени, структуры содержат поля, функции — параметры и возврат; этого
// достаточно, чтобы не хранить весь AST.
//
// Способ кэширования — переменные длины: тип кодируется префиксом, затем
// полезной нагрузкой. Объекты `#1c`-привязок поддерживают имя объекта
// в исходном написании.

import type * as A from "../ast/nodes.js";
import type { Span } from "../ast/span.js";

/** Версия формата: при изменении AST старые кеши игнорируются. */
export const CACHE_VERSION = 4;

const EMPTY_SPAN: Span = {
  file: "<decls>",
  start: { line: 1, column: 1, offset: 0 },
  end: { line: 1, column: 1, offset: 0 },
};

/** Компактный вид деклараций: только то, что нужно подсказкам. */
export interface CompactDecls {
  version: number;
  /** `[имя в нижнем регистре, AST типа]` в порядке объявления. */
  aliases: [string, A.TypeExpr][];
  /** `[ключ платформенного имени, имя псевдонима, исходное имя объекта]`. */
  maps: [string, string, string][];
  /**
   * Экспортные функции модулей (`Функция X_Метод(…): Тип`) — для методов
   * менеджеров и модулей: `[имя, параметры, тип возврата | null]`.
   */
  functions?: [string, A.Param[], A.TypeExpr | null][];
}

/**
 * Взять объявления типов из разобранного файла деклараций. Позиции (`span`)
 * не копируем: они тяжелее самого типа и для подсказок не нужны — на место
 * подставляется пустой диапазон.
 */
export function compactDecls(file: A.SourceFile): CompactDecls {
  const aliases: [string, A.TypeExpr][] = [];
  const maps: [string, string, string][] = [];
  const functions: [string, A.Param[], A.TypeExpr | null][] = [];
  for (const item of file.items) {
    if (item.kind === "TypeAliasDecl") {
      aliases.push([item.name.toLowerCase(), stripSpans(item.type) as A.TypeExpr]);
    } else if (item.kind === "PlatformTypeMap") {
      const dot = item.platformName.indexOf(".");
      const objectName = dot > 0 ? item.platformName.slice(dot + 1) : item.platformName;
      maps.push([item.platformName.toLowerCase(), item.aliasName, objectName]);
    } else if (item.kind === "FunctionDecl") {
      const params = item.params.map((p) => ({
        ...p,
        type: p.type ? stripSpans(p.type) : null,
        defaultValue: null,
        span: EMPTY_SPAN,
      }));
      functions.push([item.name, params, item.returnType ? stripSpans(item.returnType) : null]);
    }
  }
  return { version: CACHE_VERSION, aliases, maps, functions };
}

/** Копия выражения типа без `span` (убирает ссылки на файлы и размеры). */
function stripSpans(te: A.TypeExpr): A.TypeExpr {
  switch (te.kind) {
    case "NamedType":
      return { kind: "NamedType", parts: te.parts, span: EMPTY_SPAN };
    case "GenericType":
      return { kind: "GenericType", name: stripSpans(te.name) as A.NamedType, args: te.args.map(stripSpans), span: EMPTY_SPAN };
    case "StructType":
      return {
        kind: "StructType",
        fields: te.fields.map((f) => ({ name: f.name, optional: f.optional, type: stripSpans(f.type), span: EMPTY_SPAN })),
        span: EMPTY_SPAN,
        ...(te.label ? { label: te.label } : {}),
      };
    case "FuncType":
      return { kind: "FuncType", params: te.params.map(stripSpans), returnType: stripSpans(te.returnType), span: EMPTY_SPAN };
    case "UnionType":
      return { kind: "UnionType", members: te.members.map(stripSpans), span: EMPTY_SPAN };
  }
}

/** Восстановить `SourceFile` из компактного вида (все объявления — как штатные). */
export function restoreDecls(compact: CompactDecls): A.SourceFile {
  const items: A.SourceFile["items"] = [];
  for (const [name, type] of compact.aliases) {
    items.push({ kind: "TypeAliasDecl", name, typeParams: [], type, span: EMPTY_SPAN });
  }
  for (const [key, aliasName, objectName] of compact.maps) {
    // Имя объекта — в исходном написании (для подписей «СправочникСсылка.Склады»).
    const display = `${key.split(".")[0]}.${objectName}`;
    items.push({ kind: "PlatformTypeMap", platformName: display, aliasName, span: EMPTY_SPAN });
  }
  for (const [name, params, returnType] of compact.functions ?? []) {
    items.push({
      kind: "FunctionDecl",
      name,
      typeParams: [],
      params,
      returnType,
      export: true,
      body: [],
      span: EMPTY_SPAN,
      declStub: true,
    });
  }
  return { kind: "SourceFile", file: "<decls>", items, span: EMPTY_SPAN };
}

// ===== проверка версии и соответствия источнику =====

export interface CacheHeader {
  version: number;
  size: number;
  mtimeMs: number;
}

export function isCacheActual(header: Partial<CacheHeader>, size: number, mtimeMs: number): boolean {
  return header.version === CACHE_VERSION && header.size === size && header.mtimeMs === Math.trunc(mtimeMs);
}
