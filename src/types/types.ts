// Type model for Typed BSL (MVP, spec v3 §4).

export type Type =
  | PrimitiveType
  | AnyType
  | UnknownType
  | GenericType
  | StructType
  | UnionType
  | FunctionType
  | CollectionType
  | TypeRefType
  | NullableNullType
  | UndefinedType
  | NeverType
  | TypeParamType
  | QueryResultType;

export interface PrimitiveType {
  kind: "Primitive";
  name: "Число" | "Строка" | "Булево" | "Дата";
}

/** Explicit escape hatch: `Любой`. */
export interface AnyType {
  kind: "Any";
}

/** `Неизвестный`: safe top type, requires narrowing before use. */
export interface UnknownType {
  kind: "Unknown";
}

export interface TypeRefType {
  kind: "TypeRef"; // значение `Тип`
}

export interface UndefinedType {
  kind: "Undefined";
}

export interface NullableNullType {
  kind: "Null";
}

/** Bottom type (unreachable / no value). */
export interface NeverType {
  kind: "Never";
}

export interface GenericType {
  kind: "Generic";
  /** Canonical collection name: Массив | Соответствие | ТаблицаЗначений */
  name: string;
  args: Type[];
}

/**
 * Результат запроса с известным составом колонок: `Выборка<Колонки>`,
 * `РезультатЗапроса<Колонки>`, `ТаблицаЗначений<Колонки>`. Тип колонок —
 * `Struct`; `name` — вид результата (в `.bsl` не выводится, всё стирается).
 */
export interface QueryResultType {
  kind: "QueryResult";
  /** `Выборка` | `РезультатЗапроса` | `ТаблицаЗначений`. */
  name: string;
  columns: StructType;
}

/** A user-declared type variable (from `Функция F<T>(...)` / `Тип X<T> = ...`). */
export interface TypeParamType {
  kind: "TypeParam";
  name: string;
}

export interface CollectionType {
  kind: "Collection";
  name: string;
  /** Element type for inferred collections (e.g. Массив<Число>). */
  element?: Type;
  /**
   * Колонки `ТаблицаЗначений`, известные из `Колонки.Добавить("Имя")`
   * (или из выгрузки запроса): `Строка = ТЗ.Добавить()` получает поля-колонки.
   */
  columns?: StructType;
}

export interface StructField {
  name: string;
  /** Key used for case-insensitive lookup. */
  key: string;
  type: Type;
  optional: boolean;
}

export interface StructType {
  kind: "Struct";
  fields: Map<string, StructField>;
  /**
   * Имя типа из метаданных (`СправочникСсылка.Склады` и т.п. — через
   * привязку `#1c`); такие структуры статичны, опечатка в поле — ошибка.
   */
  meta?: string;
  /** Псевдоним, чьи поля ещё вычисляются (заглушка для взаимных ссылок). */
  alias?: string;
  /** Исходное написание объекта (`Склады`) для подписи типа метаданных. */
  metaObject?: string;
}

export interface UnionType {
  kind: "Union";
  members: Type[];
}

export interface FunctionType {
  kind: "Function";
  /** `null` means variadic: any number/type of arguments. */
  params: Type[] | null;
  returnType: Type;
  /** Declared type parameters of a generic routine (e.g. `<T>`). */
  typeParams?: string[];
}

// ===== constructors =====

export const NUMBER: PrimitiveType = { kind: "Primitive", name: "Число" };
export const STRING: PrimitiveType = { kind: "Primitive", name: "Строка" };
export const BOOLEAN: PrimitiveType = { kind: "Primitive", name: "Булево" };
export const DATE: PrimitiveType = { kind: "Primitive", name: "Дата" };
export const ANY: AnyType = { kind: "Any" };
export const UNKNOWN: UnknownType = { kind: "Unknown" };
export const TYPE_REF: TypeRefType = { kind: "TypeRef" };
export const UNDEFINED: UndefinedType = { kind: "Undefined" };
export const NULL: NullableNullType = { kind: "Null" };
export const NEVER: NeverType = { kind: "Never" };

export function union(members: Type[]): Type {  const flat: Type[] = [];
  for (const m of members) {
    if (m.kind === "Union") flat.push(...m.members);
    else flat.push(m);
  }
  const unique: Type[] = [];
  for (const m of flat) {
    if (m.kind === "Never") continue;
    if (!unique.some((u) => equalTypes(u, m))) unique.push(m);
  }
  if (unique.length === 0) return NEVER;
  if (unique.length === 1) return unique[0]!;
  return { kind: "Union", members: unique };
}

export function equalTypes(a: Type, b: Type): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "Primitive":
      return a.name === (b as PrimitiveType).name;
    case "Generic": {
      const g = b as GenericType;
      return (
        a.name.toLowerCase() === g.name.toLowerCase() &&
        a.args.length === g.args.length &&
        a.args.every((t, i) => equalTypes(t, g.args[i]!))
      );
    }
    case "Collection": {
      const c = b as CollectionType;
      if (a.name.toLowerCase() !== c.name.toLowerCase()) return false;
      if (a.columns === undefined && c.columns === undefined) return true;
      if (a.columns === undefined || c.columns === undefined) return false;
      return equalTypes(a.columns, c.columns);
    }
    case "Struct": {
      const s = b as StructType;
      if (a.fields.size !== s.fields.size) return false;
      for (const [k, f] of a.fields) {
        const g = s.fields.get(k);
        if (!g || g.optional !== f.optional || !equalTypes(f.type, g.type)) return false;
      }
      return true;
    }
    case "Union": {
      const u = b as UnionType;
      return (
        a.members.length === u.members.length &&
        a.members.every((t) => u.members.some((v) => equalTypes(t, v)))
      );
    }
    case "Function": {
      const f = b as FunctionType;
      const sameParams =        a.params === null || f.params === null
          ? a.params === f.params
          : a.params.length === f.params.length && a.params.every((t, i) => equalTypes(t, f.params![i]!));
      return sameParams && equalTypes(a.returnType, f.returnType);
    }
    case "QueryResult": {
      const q = b as QueryResultType;
      return a.name.toLowerCase() === q.name.toLowerCase() && equalTypes(a.columns, q.columns);
    }
    case "TypeParam":
      return a.name.toLowerCase() === (b as TypeParamType).name.toLowerCase();
    default:
      return true;
  }
}

export function isAssignable(source: Type, target: Type): boolean {
  // Type parameters are resolved by substitution before compatibility checks;
  // an unresolved one behaves as a universal type variable.
  if (source.kind === "TypeParam" || target.kind === "TypeParam") return true;
  if (target.kind === "Any" || source.kind === "Any") return true;
  if (source.kind === "Never") return true;
  if (source.kind === "Unknown") {
    return target.kind === "Unknown";
  }
  if (target.kind === "Unknown") return true;
  if (source.kind === "Union") {
    return source.members.every((m) => isAssignable(m, target));
  }
  if (target.kind === "Union") {
    return target.members.some((m) => isAssignable(source, m));
  }
  if (equalTypes(source, target)) return true;
  if (source.kind === "Primitive" && target.kind === "Primitive") {
    return source.name === target.name;
  }
  if (source.kind === "Collection" && target.kind === "Generic") {
    // Bare `Новый Массив` / `Новый Соответствие` is refined by the declared
    // generic annotation: `X: Массив<Строка> = Новый Массив`.
    return source.name.toLowerCase() === target.name.toLowerCase();
  }
  if (source.kind === "Collection" && target.kind === "Struct") {
    // `Новый Структура(...)` is checked against the target structural type by
    // the checker (field/arg matching); here it is structurally compatible.
    return true;
  }
  if (source.kind === "Struct" && target.kind === "Collection") {
    // Обратное: параметр типа «Структура» (Collection «Структура» из
    // синтакс-помощника) принимает любую структуру (`Struct`).
    if (target.name.toLowerCase() === "структура") return true;
    // Встроенное перечисление (`РежимЗаписиДокумента.Запись` — Struct с `meta`)
    // в параметре платформенного метода, где тип назван по имени перечисления
    // (`Collection{name:"РежимЗаписиДокумента"}` из синтакс-помощника).
    if (source.meta && source.meta.toLowerCase() === target.name.toLowerCase()) return true;
    return false;
  }
  if (source.kind === "Generic" && target.kind === "Generic") {
    return (
      source.name.toLowerCase() === target.name.toLowerCase() &&
      source.args.length === target.args.length &&
      source.args.every((t, i) => {
        const tt = target.args[i]!;
        return tt.kind === "Any" || isAssignable(t, tt);
      })
    );
  }
  if (source.kind === "Generic" && target.kind === "Collection") {
    return source.name.toLowerCase() === target.name.toLowerCase();
  }
  if (source.kind === "Function" && target.kind === "Function") {
    // Функциональная совместимость: параметры контравариантны, результат
    // ковариантен; `Любой` — это «любой тип» в шаблоне сигнатуры.
    if (source.params === null || target.params === null) return true;
    if (source.params.length !== target.params.length) return false;
    const paramsOk = source.params.every((sp, i) => {
      const tp = target.params![i]!;
      return tp.kind === "Any" || sp.kind === "Any" || isAssignable(tp, sp);
    });
    return paramsOk && isAssignable(source.returnType, target.returnType);
  }
  if (source.kind === "Struct" && target.kind === "Struct") {
    for (const [k, tf] of target.fields) {
      const sf = source.fields.get(k);
      if (!sf) {
        if (tf.optional) continue;
        return false;
      }
      if (!isAssignable(sf.type, tf.type)) return false;
    }
    return true;
  }
  return false;
}

const META_PREFIX_DISPLAY: Record<string, string> = {
  справочникссылка: "СправочникСсылка",
  документссылка: "ДокументСсылка",
  планобменассылка: "ПланОбменаСсылка",
  планвидовхарактеристикссылка: "ПланВидовХарактеристикСсылка",
  бизнеспроцессссылка: "БизнесПроцессСсылка",
  задачассылка: "ЗадачаСсылка",
  справочникобъект: "СправочникОбъект",
  документобъект: "ДокументОбъект",
  планобменаобъект: "ПланОбменаОбъект",
  планвидовхарактеристикобъект: "ПланВидовХарактеристикОбъект",
  справочники: "Справочники",
  документы: "Документы",
  планыобмена: "ПланыОбмена",
};

/** `справочникссылка.склады` → `СправочникСсылка.Склады`: префикс по таблице. */
function metaDisplayName(meta: string, objectName?: string): string {
  const dot = meta.indexOf(".");
  if (dot < 0) return meta;
  const prefix = META_PREFIX_DISPLAY[meta.slice(0, dot).toLowerCase()];
  return prefix ? `${prefix}.${objectName ?? meta.slice(dot + 1)}` : meta;
}

export function typeToString(t: Type): string {
  switch (t.kind) {
    case "Primitive":
      return t.name;
    case "Any":
      return "Любой";
    case "Unknown":
      return "Неизвестный";
    case "TypeRef":
      return "Тип";
    case "Undefined":
      return "Неопределено";
    case "Null":
      return "Null";
    case "Never":
      return "Никогда";
    case "Generic":
      return `${t.name}<${t.args.map(typeToString).join(", ")}>`;
    case "Collection": {
      // Колонки известны и у `ТаблицаЗначений`, и у `СтрокаТаблицыЗначений`.
      if (t.columns) {
        const fields = [...t.columns.fields.values()]
          .map((f) => `${f.name}: ${typeToString(f.type)}`)
          .join(", ");
        return `${t.name}<{ ${fields} }>`;
      }
      return t.element ? `${t.name}<${typeToString(t.element)}>` : t.name;
    }
    case "QueryResult": {
      const fields = [...t.columns.fields.values()]
        .map((f) => `${f.name}: ${typeToString(f.type)}`)
        .join(", ");
      return `${t.name}<{ ${fields} }>`;
    }
    case "Struct": {
      // Тип из метаданных (`#1c СправочникСсылка.X`): показываем имя 1С,
      // а не перечисление реквизитов; объект — в исходном написании.
      if (t.meta) {
        return metaDisplayName(t.meta, t.metaObject);
      }
      const fields = [...t.fields.values()]
        .map((f) => `${f.name}${f.optional ? "?" : ""}: ${typeToString(f.type)}`)
        .join(", ");
      return `Структура<{ ${fields} }>`;
    }
    case "Union":
      return t.members.map(typeToString).join(" | ");
    case "Function":
      return `(${t.params === null ? "..." : t.params.map(typeToString).join(", ")}) => ${typeToString(t.returnType)}`;
    case "TypeParam":
      return t.name;
  }
}
