// Declarations for 1C platform objects constructed via `Новый <Тип>(...)`
// (Запрос, ТаблицаЗначений, ДеревоЗначений, ОписаниеТипов, Файл, ...).
//
// These objects are not collections with an element type; they carry a
// "platform kind" so the checker can resolve their methods and properties.
// Unknown kinds remain `Любой` in the caller.

import type { Type } from "../types/types.js";
import * as T from "../types/types.js";
import { PLATFORM_METHODS } from "./platform-methods-data.js";

export interface MethodSig {
  returnType: Type;
  params?: Type[];
  /** Accept any number/type of arguments (platform variadic). */
  variadic?: boolean;
  /** Это свойство (поле), а не метод: `Выборка.Колонка`, `Структура.Поле`. */
  property?: boolean;
}

export interface ObjectDef {
  /** Canonical Russian name as written by authors (`Запрос`). */
  name: string;
  methods: Map<string, MethodSig>;
  /** Тип «открытый»: набор членов не закрыт (например, выборка запроса). */
  open?: boolean;
}

const STR = T.STRING;
const NUM = T.NUMBER;
const BOOL = T.BOOLEAN;
const DATE = T.DATE;
const UNDEF = T.UNDEFINED;
const ANY = T.ANY;

/** Platform object receiver: a `Collection`/named type with own methods. */
export function objectKindOf(t: Type): string | null {
  if (t.kind === "Collection" || t.kind === "Generic") {
    const n = t.name.toLowerCase();
    if (OBJECT_DEFS.has(n)) return OBJECT_DEFS.get(n)!.name;
  }
  return null;
}

function m(entries: [string, MethodSig][]): Map<string, MethodSig> {
  return new Map(entries.map(([k, v]) => [k.toLowerCase(), v]));
}

export const OBJECT_DEFS: Map<string, ObjectDef> = new Map(
  (
    [
      [
        "запрос",
        {
          name: "Запрос",
          methods: m([
            ["текст", { returnType: STR, params: [] }],
            ["установитьпараметр", { returnType: UNDEF, params: [STR, ANY] }],
            ["выполнить", { returnType: anyObj("РезультатЗапроса") }],
            ["выполнитьпакет", { returnType: anyObj("РезультатЗапроса") }],
            ["выполнитьпопакету", { returnType: anyObj("РезультатЗапроса") }],
          ]),
        },
      ],
      [
        "таблицазначений",
        {
          name: "ТаблицаЗначений",
          methods: m([
            ["колонки", { returnType: anyObj("КоллекцияКолонок") }],
            ["добавить", { returnType: anyObj("СтрокаТаблицыЗначений") }],
            ["вставить", { returnType: anyObj("СтрокаТаблицыЗначений"), params: [NUM] }],
            ["удалить", { returnType: UNDEF, params: [NUM] }],
            ["очистить", { returnType: UNDEF }],
            ["количество", { returnType: NUM }],
            ["получить", { returnType: anyObj("СтрокаТаблицыЗначений"), params: [NUM] }],
            ["найти", { returnType: anyObj("СтрокаТаблицыЗначений"), params: [ANY, STR, ANY] }],
            ["найтистроки", { returnType: anyObj("Массив"), params: [ANY, STR] }],
            ["выгрузить", { returnType: anyObj("Массив"), variadic: true }],
            ["загрузить", { returnType: UNDEF, params: [anyObj("Массив")] }],
            ["выгрузитьколонку", { returnType: anyObj("Массив"), params: [STR] }],
            ["скопировать", { returnType: anyObj("ТаблицаЗначений") }],
            ["индексы", { returnType: anyObj("ИндексКоллекции"), variadic: true }],
          ]),
        },
      ],
      [
        "деревозначений",
        {
          name: "ДеревоЗначений",
          methods: m([
            ["строки", { returnType: anyObj("КоллекцияСтрокДерева") }],
            ["колонки", { returnType: anyObj("КоллекцияКолонок") }],
            ["количество", { returnType: NUM }],
            ["найти", { returnType: anyObj("СтрокаДереваЗначений"), params: [ANY, STR, ANY] }],
          ]),
        },
      ],
      [
        "граница",
        {
          name: "Граница",
          methods: m([
            ["значение", { returnType: ANY }],
            ["видграницы", { returnType: anyObj("ВидГраницы") }],
          ]),
        },
      ],
      [
        "описаниетипов",
        {
          name: "ОписаниеТипов",
          methods: m([
            ["типы", { returnType: anyObj("Массив") }],
            ["квалификаторы", { returnType: anyObj("Массив") }],
            ["привестизначение", { returnType: T.TYPE_REF, params: [ANY] }],
            ["содержиттип", { returnType: BOOL, params: [T.TYPE_REF] }],
            ["содержит", { returnType: BOOL, params: [ANY] }],
          ]),
        },
      ],
      [
        "файл",
        {
          name: "Файл",
          methods: m([
            ["существует", { returnType: BOOL, params: [] }],
            ["размер", { returnType: NUM, params: [] }],
            ["полноеимя", { returnType: STR, params: [] }],
            ["имя", { returnType: STR, params: [] }],
            ["имябезрасширения", { returnType: STR, params: [] }],
            ["расширение", { returnType: STR, params: [] }],
            ["каталог", { returnType: STR, params: [] }],
            ["получитьвремяизменения", { returnType: DATE, params: [] }],
            ["создать", { returnType: UNDEF }],
            ["удалить", { returnType: UNDEF }],
            ["копировать", { returnType: UNDEF, params: [STR] }],
            ["переместить", { returnType: UNDEF, params: [STR] }],
            ["переименовать", { returnType: UNDEF, params: [STR] }],
          ]),
        },
      ],
      [
        "результатзапроса",
        {
          name: "РезультатЗапроса",
          methods: m([
            ["выбрать", { returnType: anyObj("ВыборкаИзРезультатаЗапроса") }],
            ["выгрузить", { returnType: anyObj("ТаблицаЗначений") }],
            ["выгрузитьколонку", { returnType: anyObj("Массив"), params: [STR] }],
            ["пустой", { returnType: BOOL }],
          ]),
        },
      ],
      [
        "выборкаизрезультатазапроса",
        {
          name: "ВыборкаИзРезультатаЗапроса",
          open: true,
          methods: m([
            ["следующий", { returnType: BOOL }],
            ["колонки", { returnType: anyObj("Массив") }],
            ["количество", { returnType: NUM }],
            ["найти", { returnType: ANY, params: [STR] }],
            ["получить", { returnType: ANY, params: [NUM] }],
            ["сбросить", { returnType: UNDEF }],
          ]),
        },
      ],
      [
        "строкатаблицызначений",
        {
          name: "СтрокаТаблицыЗначений",
          // Только реальные методы строки (Владелец). Поля-колонки —
          // свойства: их даёт тип с колонками (`ТаблицаЗначений<{…}>`),
          // а `вставить`/`получить`/`удалить` у строки таблицы нет
          // (это методы таблицы/коллекции колонок, не строки).
          methods: m([["владелец", { returnType: ANY }]]),
        },
      ],
      [
        "коллекцияколонок",
        {
          name: "КоллекцияКолонок",
          methods: m([
            ["колонки", { returnType: anyObj("КоллекцияКолонок") }],
            ["количество", { returnType: NUM }],
            ["очистить", { returnType: UNDEF }],
            // Полный набор (Добавить, Вставить, Удалить, Найти, Получить, …)
            // подтягивается из PLATFORM_METHODS (КоллекцияКолонокТаблицыЗначений).
          ]),
        },
      ],
      [
        "индексколлекции",
        {
          name: "ИндексКоллекции",
          open: true,
          methods: m([
            ["количество", { returnType: NUM }],
          ]),
        },
      ],
      [
        "коллекциястрокдерева",
        {
          name: "КоллекцияСтрокДерева",
          open: true,
          methods: m([
            ["количество", { returnType: NUM }],
          ]),
        },
      ],
      [
        "строкадеревазначений",
        {
          name: "СтрокаДереваЗначений",
          open: true,
          methods: m([
            ["вставить", { returnType: UNDEF, variadic: true }],
            ["получить", { returnType: ANY, params: [STR] }],
            ["удалить", { returnType: UNDEF, params: [STR] }],
          ]),
        },
      ],
      [
        "дерево", // internal helper name
        {
          name: "Дерево",
          methods: m([]),
        },
      ],
    ] as [string, ObjectDef][]
  ).map(([k, v]) => [k, v]),
);

function anyObj(name: string): Type {
  return { kind: "Collection", name };
}

/** Русское имя типа из синтакс-помощника → T.Type (для возврата методов). */
function typeFromName(name: string): Type {
  const n = name.trim().replace(/\s+/g, " ");
  if (!n || n === "Произвольный" || n === "Любой") return T.ANY;
  if (n === "Строка") return T.STRING;
  if (n === "Число") return T.NUMBER;
  if (n === "Булево") return T.BOOLEAN;
  if (n === "Дата") return T.DATE;
  if (n === "Неопределено") return T.UNDEFINED;
  if (n === "Тип") return T.TYPE_REF;
  if (n === "Массив" || n === "Структура" || n === "Соответствие" || n === "ТаблицаЗначений" || n === "ДеревоЗначений") {
    return { kind: "Collection", name: n };
  }
  // Прочее — как «объект» по имени (тот же вид, что anyObj).
  return { kind: "Collection", name: n };
}

/**
 * Дополнить OBJECT_DEFS методами из синтакс-помощника платформы
 * (PLATFORM_METHODS, сгенерирован из shcntx_ru.hbk): добавляются только
 * методы, которых ещё нет в ручной модели; возврат — по строке «Тип: …»,
 * параметры — из типов синтакс-помощника (если есть «Произвольный» или
 * необязательные — `variadic`, чтобы не ругаться на допустимые вызовы).
 */
function typeFromTypeName(name: string): Type {
  const n = name.trim().replace(/\s+/g, " ");
  if (!n || n === "Произвольный" || n === "Любой") return T.ANY;
  if (n.includes(",")) {
    const parts = n.split(",").map((x) => x.trim()).filter(Boolean);
    const types = parts.map(typeFromTypeName);
    return types.length === 1 ? types[0]! : T.union(types);
  }
  const iz = /^(Массив|Структура|Соответствие)\s+из\s+(.+)$/i.exec(n);
  if (iz) {
    const base = iz[1]!.toLowerCase();
    const elem = typeFromTypeName(iz[2]!);
    return { kind: "Generic", name: base.charAt(0).toUpperCase() + base.slice(1), args: [elem] };
  }
  return typeFromName(n);
}
/**
 * Ручные имена нашей модели → имя объекта в синтакс-помощнике (`PLATFORM_METHODS`),
 * когда они различаются: `КоллекцияКолонок` (наше общее для ТЗ и дерева) ↔
 * `КоллекцияКолонокТаблицыЗначений`.
 */
const PLATFORM_DEF_ALIASES: Record<string, string> = {
  коллекцияколонок: "КоллекцияКолонокТаблицыЗначений",
  коллекцияколонокдерева: "КоллекцияКолонокДереваЗначений",
  коллекциястрокдерева: "КоллекцияСтрокДереваЗначений",
  индексколлекции: "ИндексыКоллекции",
};
for (const [ru] of Object.entries(PLATFORM_METHODS)) {
  const key = ru.toLowerCase();
  let def = OBJECT_DEFS.get(key);
  if (!def) {
    // Обратный поиск по алиасу: ручное имя, для которого это — платформенное.
    for (const [ours, platformRu] of Object.entries(PLATFORM_DEF_ALIASES)) {
      if (platformRu.toLowerCase() === key) {
        def = OBJECT_DEFS.get(ours);
        break;
      }
    }
  }
  if (!def) continue;
  const info = PLATFORM_METHODS[ru]!;
  for (const [mru, m] of Object.entries(info.methods)) {
    const mk = mru.toLowerCase();
    // Возврат из синтакс-помощника — как тип параметра: «Число, Неопределено» →
    // объединение, «Массив из X» → коллекция и т.п.
    const genRet = typeFromTypeName(m.ret);
    const params = m.params.map((p) => typeFromTypeName(p.type));
    // variadic — только если есть необязательные параметры: «Произвольный»
    // параметр имеет тип `Любой` (типы не проверяются), но арность — строгая.
    const variadic = m.params.some((p) => p.optional);
    const sig: MethodSig = m.params.length === 0 ? { returnType: genRet, params: [] } : { returnType: genRet, params, variadic };
    const existing = def.methods.get(mk);
    if (existing) {
      // Метод уже есть в ручной модели. Возврат ручной оставляем (он может
      // быть типизированнее: СтрокаТаблицыЗначений и т.п.), а список параметров
      // берём из синтакс-помощника, если он там есть (ручные могли устареть).
      if (m.params.length > 0) {
        existing.params = params;
        existing.variadic = variadic;
      }
      continue;
    }
    def.methods.set(mk, sig);
  }
}

/** Concrete platform object type for `Новый <Объект>`. */
export function objectType(name: string): Type {
  return { kind: "Collection", name };
}

/** Может ли у объекта быть член, которого нет в нашей таблице. */
export function isOpenObject(name: string): boolean {
  return OBJECT_DEFS.get(name.toLowerCase())?.open === true;
}

/** Methods for a platform object by canonical name. */
export function objectMethodsFor(name: string): Map<string, MethodSig> | null {
  const def = OBJECT_DEFS.get(name.toLowerCase());
  return def ? def.methods : null;
}

/** `Новый <Имя>` result type. Unknown names remain `Любой` at the caller. */
export function newObjectType(parts: string[]): Type | null {
  const name = parts.join(".");
  if (OBJECT_DEFS.has(name.toLowerCase())) {
    return objectType(OBJECT_DEFS.get(name.toLowerCase())!.name);
  }
  return null;
}
