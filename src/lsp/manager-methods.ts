// Методы менеджеров конфигурации для подсказок: `Справочники.Склады.НайтиПоНаименованию(…)`.
//
// В декларациях (`tsl decls`) есть `#1c Справочники.X = XМенеджер`, но тип
// менеджера — псевдоним на `X.Менеджер`, который сам по себе ничего не
// описывает. Для проверки типов этого достаточно (реквизиты дают ссылки), а
// для редактора нужны методы: стандартные у всех менеджеров и функции
// модуля менеджера из деклараций (`Функция X_Метод(...) Экспорт`).

import type * as A from "../ast/nodes.js";
import * as T from "../types/types.js";
import { declsIndexOf, type DeclsLike } from "./decls-index.js";

/** Коллекции менеджеров 1С: `#1c <коллекция>.<Объект>`. */
const MANAGER_COLLECTIONS = [
  "справочники",
  "документы",
  "планыобмена",
  "планывидовхарактеристик",
  "бизнеспроцессы",
  "задачи",
];

/** Стандартные методы менеджера объекта (есть у всех видах метаданных). */
const STANDARD_MANAGER_METHODS = [
  "НайтиПоКоду",
  "НайтиПоНаименованию",
  "НайтиПоКодуИНаименованию",
  "СоздатьЭлемент",
  "СоздатьГруппу",
  "ПолучитьСсылку",
  "ПустаяСсылка",
  "Предопределенный",
];

/**
 * Методы менеджера `<коллекция>.<объект>` из текстов деклараций:
 * стандартные + экспортные функции модуля менеджера (`X_Метод`).
 * `null` — привязки нет.
 */
export function managerMembers(platformKey: string, decls: DeclsLike): Map<string, T.Type> | null {
  const [collection, objectName] = splitPlatform(platformKey);
  if (!collection || !objectName || !MANAGER_COLLECTIONS.includes(collection.toLowerCase())) return null;
  const members = new Map<string, T.Type>();
  for (const name of STANDARD_MANAGER_METHODS) {
    members.set(name.toLowerCase(), {
      kind: "Function",
      params: null,
      returnType: T.union([T.ANY, T.UNDEFINED]),
      label: name,
    } as T.Type);
  }
  const prefix = `${objectName}_`.toLowerCase();
  for (const item of declsIndexOf(decls).functions) {
    if (!item.name.toLowerCase().startsWith(prefix)) continue;
    const method = item.name.slice(objectName.length + 1);
    if (method === "") continue;
    members.set(method.toLowerCase(), {
      kind: "Function",
      params: item.params.map((p) => (p.type ? simpleType(p.type) : T.ANY)),
      returnType: item.returnType ? simpleType(item.returnType) : T.ANY,
      label: method,
    } as T.Type);
  }
  return members;
}

/**
 * Члены менеджера по пути приёмника (`Справочники.Склады`): стандартные
 * методы и модуль менеджера. `null` — это не коллекция менеджеров.
 */
export function managerPathMembers(path: string, decls: DeclsLike): Map<string, T.Type> | null {
  return managerMembers(path.toLowerCase(), decls);
}

/**
 * Члены ссылки на объект (`СправочникСсылка.X`, `ДокументСсылка.X`):
 * реквизиты из `Структура<{…}>` по привязке `#1c`. `null` — привязки нет.
 */
export function referenceMembers(platformKey: string, decls: DeclsLike): Map<string, T.Type> | null {
  const index = declsIndexOf(decls);
  const maps = index.platformMaps;
  const structures = index.structs;
  const alias = maps.get(platformKey);
  if (!alias) return null;
  // `#1c Справочники.X = XМенеджер` — менеджер: берём реквизиты ссылки
  // (`#1c СправочникСсылка.X`), они же — поля отбора.
  const refAlias = alias.toLowerCase().endsWith("менеджер")
    ? maps.get(`справочникссылка.${platformKey.slice(platformKey.indexOf(".") + 1)}`) ??
      maps.get(`документссылка.${platformKey.slice(platformKey.indexOf(".") + 1)}`)
    : undefined;
  const fields = structures.get((refAlias ?? alias).toLowerCase());
  if (!fields) return null;
  const members = new Map<string, T.Type>();
  for (const f of fields) members.set(f.name, f.type ? simpleType(f.type) : T.ANY);
  return members;
}

/** `справочники.склады` → `["справочники", "склады"]` (имя без точек). */
function splitPlatform(key: string): [string, string] | [null, null] {
  const dot = key.indexOf(".");
  if (dot < 0) return [null, null];
  return [key.slice(0, dot), key.slice(dot + 1)];
}

/** Простой тип для подписей: примитивы, ссылки по `#1c` — `Любой`. */
function simpleType(te: A.TypeExpr): T.Type {
  if (te.kind === "NamedType" && te.parts.length === 1) {
    switch (te.parts[0]!.toLowerCase()) {
      case "строка":
        return T.STRING;
      case "число":
        return T.NUMBER;
      case "булево":
        return T.BOOLEAN;
      case "дата":
        return T.DATE;
      case "неопределено":
        return T.UNDEFINED;
      default:
        return T.ANY;
    }
  }
  if (te.kind === "UnionType") return T.union(te.members.map(simpleType));
  return T.ANY;
}
