// Platform declarations for the MVP: base types, constructors and a handful
// of collection methods. §4 of the spec.

import type { Type } from "../types/types.js";
import * as T from "../types/types.js";
import type { MethodSig } from "./platform-methods.js";
export type { MethodSig } from "./platform-methods.js";
import { builtinMethodsFor, SPECIAL_GLOBALS } from "./platform-methods.js";
import { objectMethodsFor, objectKindOf, OBJECT_DEFS } from "./platform-objects.js";
import { PLATFORM_METHODS, PLATFORM_GLOBALS, PLATFORM_TYPE_METHODS } from "./platform-methods-data.js";


export interface BuiltinValue {
  type: Type;
  methods: Map<string, MethodSig>;
}

export interface BuiltinFunction {
  returnType: Type;
  params?: Type[];
  variadic?: boolean;
}

/**
 * Whether a member is a property (accessed as `Obj.Свойство`) rather than a
 * method: method signatures omit `params` when they take no arguments, while
 * properties declare an explicit empty `params: []`.
 */
export function isPropertySig(sig: MethodSig | undefined): boolean {
  if (sig?.property) return true;
  return sig !== undefined && Array.isArray(sig.params) && sig.params.length === 0;
}


/** Тип результата `Массив.Отобразить`: `Массив<возврат функции>`. */
function mapResultType(fn: Type | undefined): Type {
  if (fn && fn.kind === "Function") {
    const rt = fn.returnType;
    return { kind: "Generic", name: "Массив", args: [rt] };
  }
  return { kind: "Collection", name: "Массив" };
}

function collectionElement(t: Type): Type {
  if (t.kind === "Generic") return t.args[0] ?? T.ANY;
  if (t.kind === "Collection") return t.element ?? T.ANY;
  if (t.kind === "Union") {
    const parts = t.members
      .filter((m) => m.kind === "Generic" || m.kind === "Collection")
      .map(collectionElement);
    return parts.length === 1 ? parts[0]! : T.ANY;
  }
  return T.ANY;
}

function collectionValue(t: Type): Type {
  if (t.kind === "Generic") return t.args[1] ?? T.ANY;
  if (t.kind === "Union") {
    const parts = t.members
      .filter((m) => m.kind === "Generic")
      .map((m) => (m as T.GenericType).args[1] ?? T.ANY);
    return parts.length === 1 ? parts[0]! : T.ANY;
  }
  return T.ANY;
}

/**
 * Методы объекта платформы из синтакс-помощника (`PLATFORM_METHODS`):
 * ключ — русское имя (`Структура`). Сигнатуры: возврат — по строке «Тип: …»,
 * аргументы — variadic (типы параметров в помощь входят как текстовые имена).
 */
function platformMethodsOf(ruName: string): Map<string, MethodSig> {
  const out = new Map<string, MethodSig>();
  const info = PLATFORM_METHODS[ruName];
  if (!info) return out;
  for (const [ru, m] of Object.entries(info.methods)) {
    out.set(ru.toLowerCase(), platformSigOf(m));
  }
  return out;
}

/**
 * Стандартные методы вида объекта из синтакс-помощника (`PLATFORM_TYPE_METHODS`):
 * `ДокументСсылка.X` → методы `ДокументСсылка` (`МоментВремени`,
 * `ПолучитьОбъект`, `УникальныйИдентификатор`, …), `ДокументОбъект.X` →
 * методы `ДокументОбъект` (`Записать`, `Прочитать`, `ЭтоНовый`, …).
 * `meta` — `документссылка.реализациятоваровуслуг` (вид до первой точки).
 */
export function typeStdMethodsOf(meta: string | undefined): Map<string, MethodSig> {
  const out = new Map<string, MethodSig>();
  if (!meta) return out;
  const kind = meta.split(".")[0]!.toLowerCase();
  for (const [ru, info] of Object.entries(PLATFORM_TYPE_METHODS)) {
    if (ru.toLowerCase() !== kind) continue;
    for (const [m, sig] of Object.entries(info.methods)) out.set(m.toLowerCase(), platformSigOf(sig));
    // Свойства вида (`ОбменДанными`, `Дата`, `Номер`, …) — поля, а не методы.
    for (const [p, sig] of Object.entries(info.props ?? {})) {
      out.set(p.toLowerCase(), { returnType: platformTypeByName(sig.ret), property: true });
    }
  }
  return out;
}

/** Сигнатура платформенного метода из записи PLATFORM_METHODS. */
export function platformSigOf(m: { ret: string; params: { type: string; optional: boolean }[] }): MethodSig {
  const returnType = platformTypeByName(m.ret);
  if (!m.params.length) {
    // Нет параметров: `params: []` — арность 0 (лишние аргументы — W3050).
    return { returnType, params: [] };
  }
  const params = m.params.map((p) => platformTypeByName(p.type));
  // variadic — если среди параметров есть необязательные (вызов может быть
  // короче сигнатуры). «Произвольный» даёт `Любой` — тип не проверяется,
  // но арность остаётся строгой.
  return { returnType, params, variadic: m.params.some((p) => p.optional) };
}

const platformTypeCache = new Map<string, T.Type>();
/**
 * Тип по строке из синтакс-помощника: «Строка», «Число», «Булево», «Дата»,
 * «Неопределено», «Тип», «Произвольный» → `Любой`; «A, B» → объединение;
 * «Массив из X» / «Структура из X» → коллекция; иначе — объект по имени.
 */
function platformTypeByName(name: string): T.Type {
  const n = name.trim().replace(/\s+/g, " ");
  if (!n || n === "Произвольный" || n === "Любой") return T.ANY;
  // Несколько типов через запятую: «Строка, Число», «Строка, ОбъектМетаданных: Форма».
  if (n.includes(",")) {
    const parts = n.split(",").map((x) => x.trim()).filter(Boolean);
    const types = parts.map((p) => platformTypeByName(p));
    return types.length === 1 ? types[0]! : T.union(types);
  }
  // «Массив из Строка», «Структура из Число» → Generic/Collection с элементом.
  const из = /^(Массив|Структура|Соответствие)\s+из\s+(.+)$/i.exec(n);
  if (из) {
    const base = из[1]!.toLowerCase();
    const elem = platformTypeByName(из[2]!);
    const nameCap = base.charAt(0).toUpperCase() + base.slice(1);
    return { kind: "Generic", name: nameCap, args: [elem] };
  }
  if (n === "Строка") return T.STRING;
  if (n === "Число") return T.NUMBER;
  if (n === "Булево") return T.BOOLEAN;
  if (n === "Дата") return T.DATE;
  if (n === "Неопределено") return T.UNDEFINED;
  if (n === "Тип") return T.TYPE_REF;
  if (n === "Массив") return { kind: "Collection", name: "Массив" };
  if (n === "Структура") return { kind: "Collection", name: "Структура" };
  if (n === "Соответствие") return { kind: "Collection", name: "Соответствие" };
  let t = platformTypeCache.get(n);
  if (!t) {
    t = { kind: "Collection", name: n };
    platformTypeCache.set(n, t);
  }
  return t;
}

/** Methods per collection name; element/value types are resolved lazily. */
export function methodsFor(base: Type): Map<string, MethodSig> {
  const m = new Map<string, MethodSig>();
  // Primitive methods (Строка/Число/Дата) and date/time accessors.
  const builtin = builtinMethodsFor(base);
  if (builtin.size > 0) return builtin;
  // `Type` value exposes a name property; keep it readable as a method/prop.
  if (base.kind === "TypeRef") {
    m.set("имя", { returnType: T.STRING });
    m.set("identifier", { returnType: T.STRING });
    return m;
  }
  // Результат запроса с известными колонками: методы результата/выборки
  // (как у платформенного объекта) + поля-колонки.
  if (base.kind === "QueryResult") {
    // Колонки — свойства (`Выборка.Поле`), не методы.
    for (const f of base.columns.fields.values()) {
      m.set(f.name.toLowerCase(), { returnType: f.type, property: true });
    }
    const objMethods = objectMethodsFor(base.name);
    if (objMethods) {
      for (const [k, v] of objMethods) if (!m.has(k)) m.set(k, v);
    }
    // `ТаблицаЗначений` с известными колонками — тоже коллекция строк.
    return m;
  }
  // `Структура` без известных полей — «открытая» (создана не литералом):
  // её состав неизвестен, члены не проверяются. Методы `Структуры` — тоже.
  // (Тип метаданных с `meta` — не «открытая» структура, даже если поля ещё
  // не подгружены: его стандартные методы — по виду.)
  if (base.kind === "Struct" && base.fields.size === 0 && base.meta === undefined) {
    // Пустая (открытая) структура: полный набор методов платформы (из
    // синтакс-помощника — `PLATFORM_METHODS`), чтобы подсказки были полными.
    for (const [name, sig] of platformMethodsOf("Структура")) m.set(name, sig);
    m.set("ключи", { returnType: { kind: "Generic", name: "Массив", args: [T.STRING] }, params: [] });
    return m;
  }
  // `СтрокаТаблицыЗначений` без схемы — колонки известны только в рантайме.
  // С известными колонками (`ТаблицаЗначений<{…}>`) поля-колонки — как у
  // структуры, плюс методы строки таблицы (Владелец и прочее из
  // синтакс-помощника).
  if (base.kind === "Collection" && base.name.toLowerCase() === "строкатаблицызначений") {
    if (base.columns) {
      for (const f of base.columns.fields.values()) {
        m.set(f.name.toLowerCase(), { returnType: f.optional ? T.union([f.type, T.UNDEFINED]) : f.type });
      }
      const all = objectMethodsFor("СтрокаТаблицыЗначений");
      if (all) for (const [k, v] of all) if (!m.has(k)) m.set(k, v);
    }
    return m;
  }
  // `Структура` field access wins over the generic collection methods.
  if (base.kind === "Struct") {
    for (const f of base.fields.values()) {
      m.set(f.name.toLowerCase(), {
        returnType: f.optional ? T.union([f.type, T.UNDEFINED]) : f.type,
      });
    }
    // Стандартные методы вида объекта (`ДокументСсылка.X`, `ДокументОбъект.X`,
    // `СправочникСсылка.X`, …): реквизиты — поля структуры, стандартные
    // методы — из синтакс-помощника по виду (`meta` до первой точки).
    if (base.meta) {
      for (const [mn, sig] of typeStdMethodsOf(base.meta)) m.set(mn, sig);
    }
  }
  // `ТаблицаЗначений` с известными колонками: строки знают свои колонки.
  if (
    (base.kind === "Collection" || base.kind === "Generic") &&
    base.name.toLowerCase() === "таблицазначений" &&
    base.kind === "Collection" &&
    base.columns
  ) {
    const row: T.Type = { kind: "Collection", name: "СтрокаТаблицыЗначений", columns: base.columns };
    m.set("добавить", { returnType: row });
    m.set("вставить", { returnType: row, params: [T.NUMBER] });
    m.set("получить", { returnType: row, params: [T.NUMBER] });
    m.set("найти", { returnType: T.union([row, T.UNDEFINED]), params: [T.ANY, T.STRING, T.ANY] });
    // Полный список методов (НайтиСтроки, Удалить, Сдвинуть, …).
    const all = objectMethodsFor("ТаблицаЗначений");
    if (all) for (const [k, v] of all) if (!m.has(k)) m.set(k, v);
    return m;
  }
  // Platform objects (Запрос, ТаблицаЗначений, ДеревоЗначений, Файл, ...).
  const objKind = objectKindOf(base);
  if (objKind) {
    const objMethods = objectMethodsFor(objKind);
    if (objMethods) return objMethods;
  }
  // Тип без ручного `OBJECT_DEFS`, но из синтакс-помощника (`ПараметрыОбменаДанными`,
  // `КоллекцияДвижений`, …): методы/свойства вида по имени типа.
  if (base.kind === "Collection" || base.kind === "Generic") {
    const std = typeStdMethodsOf(base.name);
    if (std.size > 0) return std;
  }
  // `collectionName` returns a lowercased key; compare canonicalized names.
  const name = collectionName(base)?.toLowerCase() ?? "";
  if (name === "массив") {
    const elem = collectionElement(base);
    m.set("добавить", { returnType: T.UNDEFINED, params: [elem] });
    m.set("количество", { returnType: T.NUMBER });
    m.set("получить", { returnType: elem, params: [T.NUMBER] });
    m.set("установить", { returnType: T.UNDEFINED, params: [T.NUMBER, elem] });
    m.set("очистить", { returnType: T.UNDEFINED });
    // Прочие методы 1С, которых нет в минимальной модели.
    m.set("вставить", { returnType: T.UNDEFINED, params: [T.NUMBER, elem] });
    m.set("удалить", { returnType: T.UNDEFINED, params: [T.NUMBER] });
    m.set("сдвинуть", { returnType: T.UNDEFINED, params: [T.NUMBER, T.NUMBER] });
    m.set("найти", { returnType: T.NUMBER, params: [elem] });
    m.set("вграницах", { returnType: T.BOOLEAN, params: [T.NUMBER] });
    m.set("скопировать", { returnType: { kind: "Collection", name: "Массив" }, params: [T.NUMBER, T.NUMBER] });
    // Функциональные методы: компилятор разворачивает их в цикл.
    m.set("отобразить", {
      returnType: { kind: "Collection", name: "Массив" },
      params: [{ kind: "Function", params: [elem], returnType: T.ANY }],
      specialize: (params) => mapResultType(params[0]),
    });
    m.set("отфильтровать", {
      returnType: { kind: "Generic", name: "Массив", args: [elem] },
      params: [{ kind: "Function", params: [elem], returnType: T.BOOLEAN }],
      specialize: (params) => {
        const pred = params[0];
        // Предикат должен давать Булево.
        if (pred && pred.kind === "Function" && pred.returnType.kind !== "Any") {
          const rt = pred.returnType;
          const ok = rt.kind === "Primitive" && rt.name === "Булево";
          if (!ok) return null;
        }
        return { kind: "Generic", name: "Массив", args: [elem] };
      },
    });
    m.set("свернуть", {
      returnType: T.ANY,
      params: [{ kind: "Function", params: [T.ANY, elem], returnType: T.ANY }, T.ANY],
      specialize: (params) => {
        const fn = params[0];
        const initial = params[1];
        if (fn && fn.kind === "Function" && fn.params && fn.params.length === 2) {
          return fn.returnType;
        }
        return initial ?? T.ANY;
      },
    });
    // `Сортировать(compareFn)` (сахар Typed BSL, в 1С у Массива такого
    // метода нет; разворачивается в стабильную сортировку слиянием в новый
    // массив): `compareFn(a, b) → Число`, `< 0` — `a` перед `b`, `> 0` — `b`
    // перед `a`, `0` — порядок не меняется. Аргумент обязателен.
    const sortResult: T.Type =
      base.kind === "Generic" ? base : { kind: "Generic", name: "Массив", args: [elem] };
    m.set("сортировать", {
      returnType: sortResult,
      params: [{ kind: "Function", params: [elem, elem], returnType: T.NUMBER }],
      specialize: (params) => {
        const cmp = params[0];
        if (cmp && cmp.kind === "Function" && cmp.params && cmp.params.length !== 2) return null;
        if (cmp && cmp.kind === "Function" && cmp.returnType.kind !== "Any") {
          const rt = cmp.returnType;
          const ok = rt.kind === "Primitive" && rt.name === "Число";
          if (!ok) return null;
        }
        return sortResult;
      },
    });
    // Англоязычные алиасы (те же сигнатуры и разворот).
    m.set("map", m.get("отобразить")!);
    m.set("filter", m.get("отфильтровать")!);
    m.set("reduce", m.get("свернуть")!);
    m.set("sort", m.get("сортировать")!);
    return m;
  }
  if (name === "соответствие") {
    const key = base.kind === "Generic" ? base.args[0] ?? T.ANY : T.ANY;
    const val = collectionValue(base);
    m.set("вставить", { returnType: T.UNDEFINED, params: [key, val] });
    m.set("получить", { returnType: T.union([val, T.UNDEFINED]), params: [key] });
    m.set("удалить", { returnType: T.UNDEFINED, params: [key] });
    m.set("количество", { returnType: T.NUMBER });
    // Сахар Typed BSL: `С.Ключи()` → `Массив<К>` (нет в 1С; разворот в цикл).
    m.set("ключи", { returnType: { kind: "Generic", name: "Массив", args: [key] }, params: [] });
    return m;
  }
  if (name === "структура") {
    if (base.kind === "Struct") {
      for (const f of base.fields.values()) {
        m.set(f.name.toLowerCase(), {
          returnType: f.optional ? T.union([f.type, T.UNDEFINED]) : f.type,
        });
      }
    }
    // Полный набор методов `Структуры` из платформенного синтакс-помощника
    // (Вставить, Удалить, Свойство, Очистить, Количество, …).
    for (const [mn, sig] of platformMethodsOf("Структура")) m.set(mn, sig);
    // Сахар Typed BSL: `С.Ключи()` → `Массив<Строка>` (в 1С метода нет —
    // компилятор разворачивает в цикл `Для Каждого … _кз.Ключ`).
    m.set("ключи", { returnType: { kind: "Generic", name: "Массив", args: [T.STRING] }, params: [] });
    return m;
  }
  if (name === "таблицазначений") {
    m.set("добавить", { returnType: T.ANY });
    m.set("количество", { returnType: T.NUMBER });
    return m;
  }
  return m;
}

export function collectionName(t: Type): string | null {
  if (t.kind === "Generic") return t.name.toLowerCase();
  if (t.kind === "Collection") return t.name.toLowerCase();
  if (t.kind === "Struct") return "структура";
  return null;
}

/** Глобальные функции платформы из синтакс-помощника (`PLATFORM_GLOBALS`). */
export function platformGlobals(): Map<string, BuiltinFunction> {
  const out = new Map<string, BuiltinFunction>();
  for (const [ru, m] of Object.entries(PLATFORM_GLOBALS)) {
    const sig = platformSigOf(m);
    out.set(
      ru.toLowerCase(),
      sig.params ? { returnType: sig.returnType, params: sig.params, variadic: sig.variadic } : { returnType: sig.returnType, variadic: sig.variadic },
    );
  }
  return out;
}

/** Global functions known to the checker. */
export const GLOBALS: Map<string, BuiltinFunction> = new Map(hashList([
  ["типзнч", { returnType: T.TYPE_REF, params: [T.ANY] }],
  ["значениезаполнено", { returnType: T.BOOLEAN, params: [T.ANY] }],
  ["вычислить", { returnType: T.ANY, params: [T.STRING, T.ANY] }],
  ["выполнить", { returnType: T.UNDEFINED, params: [T.STRING] }],
  ["сообщить", { returnType: T.UNDEFINED, variadic: true }],
  ["строка", { returnType: T.STRING, params: [T.ANY] }],
  ["число", { returnType: T.NUMBER, params: [T.ANY] }],
  ["булево", { returnType: T.BOOLEAN, params: [T.ANY] }],
  ["дата", { returnType: T.DATE, variadic: true }],
  ["тип", { returnType: T.TYPE_REF, params: [T.STRING] }],
  ["новый", { returnType: T.ANY, variadic: true }],
  ["пустаястрока", { returnType: T.BOOLEAN }],
  ["неопределено", { returnType: T.UNDEFINED }],
  ...SPECIAL_GLOBALS,
  // Платформенные глобальные функции (`ТекущаяДата()`, `НачалоМесяца(…)`, …):
  // руки (`SPECIAL_GLOBALS`) важнее, поэтому платформенные — после.
  ...platformGlobals(),
]));

function hashList(entries: [string, BuiltinFunction][]): [string, BuiltinFunction][] {
  return entries;
}

/** Type name resolution for annotations and `Новый`. */
export function resolveTypeName(parts: string[]): Type {
  // `СправочникСсылка.X` / `ДокументСсылка.X` / типы платформы с точкой —
  // имена, которых нет в модели типов: для проверки это «Любой».
  if (parts.length > 1) return T.ANY;
  const head = parts[0]!.toLowerCase();
  switch (head) {
    case "число":
      return T.NUMBER;
    case "строка":
      return T.STRING;
    case "булево":
      return T.BOOLEAN;
    case "дата":
      return T.DATE;
    case "неопределено":
      return T.UNDEFINED;
    case "null":
      return T.NULL;
    case "тип":
      return T.TYPE_REF;
    case "любой":
      return T.ANY;
    case "неизвестный":
      return T.UNKNOWN;
    case "массив":
      return { kind: "Collection", name: "Массив" };
    case "соответствие":
      return { kind: "Collection", name: "Соответствие" };
    case "таблицазначений":
      return { kind: "Collection", name: "ТаблицаЗначений" };
    case "структура":
      return { kind: "Collection", name: "Структура" };
    default: {
      // Platform objects (Запрос, Файл, ТаблицаЗначений, ...) keep their kind.
      const def = OBJECT_DEFS.get(head);
      if (def) return { kind: "Collection", name: def.name };
      // Неизвестное имя типа. Квалифицированные платформенные имена
      // (`СправочникСсылка.Номенклатура`) — допустимая динамика (`Любой`),
      // простое имя (`Зкз` — опечатка) — ошибка (её выдаёт чекер).
      return parts.length > 1 ? T.ANY : T.UNKNOWN;
    }
  }
}
