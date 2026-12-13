// Резолв типа из аннотации `.tsl` для подсказок: пользовательские псевдонимы
// (`Тип А = …`) и встроенные контейнеры (`Массив<T>`, `Соответствие<K, V>`).

import type * as A from "../ast/nodes.js";
import { objRefMetaOf } from "./metadata-keys.js";
import { parse as parseSource } from "../parser/parser.js";
import * as T from "../types/types.js";

/** Тип по `TypeExpr` с псевдонимами из `aliases` (имя → выражение). */
/**
 * Псевдонимы типов для резолва: собственный псевдоним `#1c`-привязки
 * (`СправочникСсылка.X` → `XСсылка`) и подпись типа 1С. Имя объекта —
 * из `#1c` (в исходном написании), а не из lower-case ключа.
 */
export function metadataAliases(decls: readonly string[], files?: readonly A.SourceFile[]): Map<string, A.TypeExpr> {
  const aliases = new Map<string, A.TypeExpr>();
  const platforms = new Map<string, string>();
  const displayName = new Map<string, string>();
  const displayPrefix: Record<string, string> = {
    справочникссылка: "СправочникСсылка",
    документссылка: "ДокументСсылка",
    планобменассылка: "ПланОбменаСсылка",
    планвидовхарактеристикссылка: "ПланВидовХарактеристикСсылка",
    бизнеспроцессссылка: "БизнесПроцессСсылка",
    задачассылка: "ЗадачаСсылка",
  };
  const sources: A.SourceFile[] = files ? [...files] : [];
  if (!files) {
    for (const text of decls) {
      try {
        sources.push(parseSource("<decls>", text).file);
      } catch {
        // битые декларации — пропускаем
      }
    }
  }
  for (const file of sources) {
    for (const item of file.items) {
      if (item.kind === "TypeAliasDecl") aliases.set(item.name.toLowerCase(), item.type);
      if (item.kind === "PlatformTypeMap") {
        platforms.set(item.platformName.toLowerCase(), item.aliasName);
        const dot = item.platformName.indexOf(".");
        if (dot > 0) displayName.set(item.platformName.toLowerCase(), item.platformName.slice(dot + 1));
      }
    }
  }
  for (const [platform, aliasName] of platforms) {
    const alias = aliases.get(aliasName.toLowerCase());
    if (!alias) continue;
    const dot = platform.indexOf(".");
    const prefix = displayPrefix[dot > 0 ? platform.slice(0, dot) : platform];
    const label = prefix && dot > 0 ? `${prefix}.${displayName.get(platform) ?? platform.slice(dot + 1)}` : undefined;
    if (alias.kind === "StructType" && label) {
      aliases.set(platform, { ...alias, label });
    } else {
      aliases.set(platform, alias);
    }
  }
  return aliases;
}

export function resolveTypeForLsp(te: A.TypeExpr, aliases: Map<string, A.TypeExpr> = new Map()): T.Type {
  switch (te.kind) {
    case "NamedType": {
      const name = te.parts.join(".").toLowerCase();
      const base: Record<string, T.Type> = {
        строка: T.STRING,
        число: T.NUMBER,
        булево: T.BOOLEAN,
        дата: T.DATE,
        неопределено: T.UNDEFINED,
        любой: T.ANY,
        "массив": { kind: "Collection", name: "Массив" },
        соответствие: { kind: "Collection", name: "Соответствие" },
        структура: { kind: "Struct", fields: new Map() },
        таблицазначений: { kind: "Collection", name: "ТаблицаЗначений" },
      };
      const fromBase = base[name];
      if (fromBase) return fromBase;
      const alias = aliases.get(name);
      if (alias) {
        const resolved = resolveTypeForLsp(alias, aliases);
        // Привязка `#1c` на тип объекта: подпись из неё перекрывает внутренний
        // `meta` (внутри `СкладыСсылка` его нет, но пусть будет явно).
        if (resolved.kind === "Struct" && alias.kind === "StructType" && alias.label) {
          return { ...resolved, meta: alias.label, metaObject: alias.label.slice(alias.label.indexOf(".") + 1) };
        }
        return resolved;
      }
      // `СправочникСсылка.X` — структура с подписью типа 1С: подсказкам нужен
      // и состав реквизитов, и имя типа в hover.
      const meta = objRefMetaOf(te.parts);
      if (meta) return { kind: "Struct", fields: new Map(), meta };
      return T.ANY;
    }
    case "GenericType": {
      const args = te.args.map((a) => resolveTypeForLsp(a, aliases));
      if (te.name.parts.join(".").toLowerCase() === "массив") {
        return { kind: "Generic", name: "Массив", args };
      }
      return { kind: "Generic", name: te.name.parts.join("."), args };
    }
    case "UnionType":
      return T.union(te.members.map((m) => resolveTypeForLsp(m, aliases)));
    case "StructType": {
      // Реквизиты — с их типами (для подсказок `Склад.Наименование`).
      const fields = new Map<string, T.StructField>();
      for (const f of te.fields) {
        fields.set(f.name.toLowerCase(), {
          name: f.name,
          key: f.name.toLowerCase(),
          type: resolveTypeForLsp(f.type, aliases),
          optional: f.optional,
        });
      }
      return {
        kind: "Struct",
        fields,
        ...(te.label ? { meta: te.label, metaObject: te.label.slice(te.label.indexOf(".") + 1) } : {}),
      };
    }
    case "FuncType":
      return T.ANY;
  }
}
