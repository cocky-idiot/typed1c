// Резолв типа из аннотации `.tsl` для подсказок: пользовательские псевдонимы
// (`Тип А = …`) и встроенные контейнеры (`Массив<T>`, `Соответствие<K, V>`).

import type * as A from "../ast/nodes.js";
import * as T from "../types/types.js";

/** Тип по `TypeExpr` с псевдонимами из `aliases` (имя → выражение). */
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
      return alias ? resolveTypeForLsp(alias, aliases) : T.ANY;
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
    case "StructType":
      return { kind: "Struct", fields: new Map() };
    case "FuncType":
      return T.ANY;
  }
}
