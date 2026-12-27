// Индекс деклараций конфигурации для подсказок LSP.
//
// Раньше `managerMembers`/`referenceMembers`/`aliasStructItems` разбирали
// тексты `decls` (`parse`) на каждый запрос подсказки — 2–5 с на УТ. Здесь
// разобранные AST (`SourceFile`) индексируются один раз, а запросы читают
// готовые карты.

import type * as A from "../ast/nodes.js";
import { parse } from "../parser/parser.js";

/** Индекс по разобранным файлам деклараций (`SourceFile[]`). */
export class DeclsIndex {
  /** Типы-псевдонимы: имя в нижнем регистре → AST типа (последнее объявление). */
  readonly aliases = new Map<string, A.TypeExpr>();
  /** Структуры-псевдонимы: имя в нижнем регистре → поля. */
  readonly structs = new Map<string, A.StructFieldType[]>();
  /** `#1c <platform>` (нижний регистр) → имя псевдонима. */
  readonly platformMaps = new Map<string, string>();
  /** `#1c <platform>` (нижний регистр) → исходное `platformName` (`#1c Справочники.Склады`). */
  readonly platformNames = new Map<string, string>();
  /** Функции модулей (`Функция X_Метод(...) Экспорт`) — по имени в нижнем регистре. */
  readonly functions: A.FunctionDecl[] = [];

  constructor(files: readonly A.SourceFile[]) {
    for (const file of files) {
      for (const item of file.items) {
        if (item.kind === "TypeAliasDecl") {
          const key = item.name.toLowerCase();
          this.aliases.set(key, item.type);
          if (item.type.kind === "StructType") this.structs.set(key, item.type.fields);
        } else if (item.kind === "PlatformTypeMap") {
          const key = item.platformName.toLowerCase();
          this.platformMaps.set(key, item.aliasName);
          if (!this.platformNames.has(key)) this.platformNames.set(key, item.platformName);
        } else if (item.kind === "FunctionDecl") {
          this.functions.push(item);
        }
      }
    }
  }

  /** Элементы `#1c`-привязок: `[ключ в нижнем регистре, исходное имя]`. */
  platformKeys(): string[] {
    return [...this.platformNames.keys()];
  }
}

/**
 * Ключ кеша для сырых текстов деклараций: массив строк — тот же объект, что
 * передал вызывающий (в тестах и инструментах). Строим индекс один раз на
 * массив, а не на каждый запрос.
 */
const rawIndexCache = new WeakMap<readonly string[], DeclsIndex>();

/** Индекс для `DeclsIndex` или сырого массива текстов деклараций. */
export function declsIndexOf(decls: readonly string[] | DeclsIndex): DeclsIndex {
  if (decls instanceof DeclsIndex) return decls;
  let idx = rawIndexCache.get(decls);
  if (!idx) {
    const files: A.SourceFile[] = [];
    for (const text of decls) {
      try {
        files.push(parse("<decls>", text).file);
      } catch {
        /* битые декларации — пропускаем */
      }
    }
    idx = new DeclsIndex(files);
    rawIndexCache.set(decls, idx);
  }
  return idx;
}

/** Тип аргумента деклараций для функций подсказок. */
export type DeclsLike = readonly string[] | DeclsIndex;
