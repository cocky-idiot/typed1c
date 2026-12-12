// Declarations for platform objects/methods beyond the core collections.
//
// Every signature is intentionally explicit: parameters and return types are
// concrete so the checker catches argument-type mistakes. Overloads are
// approximated by the most permissive variant that keeps the return type
// useful. Everything unknown still falls back to `Любой` in the caller.

import type { Type } from "../types/types.js";
import * as T from "../types/types.js";

export interface MethodSig {
  returnType: Type;
  params?: Type[];
  /** If true, check arity but accept any argument types. */
  variadic?: boolean;
  /** Это свойство (поле), а не метод: `Выборка.Колонка`, `Структура.Поле`. */
  property?: boolean;
  /**
   * Дополнительные сигнатуры-шаблоны: тип результата зависит от типа
   * functional-параметра (Отобразить/Отфильтровать/Свернуть).
   */
  specialize?: (params: Type[]) => Type | null;
}

export interface PlatformTypeDef {
  /** Canonical type name (lowercase key). */
  key: string;
  /** Base type used to model the object. */
  base: Type;
  /** Methods/properties exposed via `.` (and `()` where called). */
  methods: Map<string, MethodSig>;
}

// Common helpers to keep the tables readable.
const STR = T.STRING;
const NUM = T.NUMBER;
const BOOL = T.BOOLEAN;
const DATE = T.DATE;
const UNDEF = T.UNDEFINED;
const ANY = T.ANY;
const TYPE = T.TYPE_REF;
const arr = (t: Type = ANY): Type => ({ kind: "Collection", name: "Массив", element: t });
const map = (k: Type = ANY, v: Type = ANY): Type => ({
  kind: "Generic",
  name: "Соответствие",
  args: [k, v],
});

function methods(entries: [string, MethodSig][]): Map<string, MethodSig> {
  return new Map(entries.map(([k, v]) => [k.toLowerCase(), v]));
}

/** Methods of the `Строка` primitive. */
const STRING_METHODS = methods([
  ["длина", { returnType: NUM }],
  ["врег", { returnType: STR }],
  ["нрег", { returnType: STR }],
  ["получить", { returnType: STR, params: [NUM, NUM] }],
  ["подстрока", { returnType: STR, params: [NUM, NUM] }],
  ["найти", { returnType: NUM, params: [STR, NUM] }],
  ["заменить", { returnType: STR, params: [STR, STR] }],
  ["сокрлп", { returnType: STR }],
  ["сокрл", { returnType: STR }],
  ["сокрп", { returnType: STR }],
  ["разделить", { returnType: arr(STR), params: [STR] }],
  ["соединить", { returnType: STR, params: [arr(STR)] }],
  ["число", { returnType: NUM }],
  ["вчисло", { returnType: NUM }],
]);

/** Methods of `Число`. */
const NUMBER_METHODS = methods([
  ["целое", { returnType: NUM }],
  ["окр", { returnType: NUM, variadic: true }],
  ["округлить", { returnType: NUM, params: [NUM, NUM] }],
  ["формат", { returnType: STR, params: [STR] }],
  ["строка", { returnType: STR }],
  ["булево", { returnType: BOOL }],
  ["количество", { returnType: NUM }],
]);

/** Methods of `Дата`. */
const DATE_METHODS = methods([
  ["год", { returnType: NUM }],
  ["месяц", { returnType: NUM }],
  ["день", { returnType: NUM }],
  ["час", { returnType: NUM }],
  ["минута", { returnType: NUM }],
  ["секунда", { returnType: NUM }],
  ["дата", { returnType: DATE }],
  ["добавить", { returnType: DATE, params: [STR, NUM] }],
  ["разность", { returnType: NUM, params: [DATE] }],
  ["формат", { returnType: STR, params: [STR] }],
  ["строка", { returnType: STR }],
]);

/** Property/method accessors for a built-in type by canonical name. */
export function builtinMethodsFor(t: Type): Map<string, MethodSig> {
  if (t.kind === "Primitive") {
    switch (t.name) {
      case "Строка":
        return STRING_METHODS;
      case "Число":
        return NUMBER_METHODS;
      case "Дата":
        return DATE_METHODS;
    }
  }
  return new Map();
}

/** Special globals with useful return types. */
export const SPECIAL_GLOBALS: [string, { returnType: Type; params?: Type[]; variadic?: boolean }][] = [
  ["строкасоединение", { returnType: STR, params: [arr(STR), STR] }],
  ["стршаблон", { returnType: STR, params: [STR, arr(ANY)] }],
  ["стрчисло", { returnType: NUM, params: [STR] }],
  ["стрдлина", { returnType: NUM, params: [STR] }],
  ["стрнайти", { returnType: NUM, params: [STR, STR, NUM] }],
  ["стрзаменить", { returnType: STR, params: [STR, STR, STR] }],
  ["стрразделить", { returnType: arr(STR), params: [STR, STR] }],
  ["стрполучить", { returnType: STR, params: [STR, NUM, NUM] }],
  ["стрподстрока", { returnType: STR, params: [STR, NUM, NUM] }],
  ["стрврег", { returnType: STR, params: [STR] }],
  ["стрнрег", { returnType: STR, params: [STR] }],
  ["стрсокрлп", { returnType: STR, params: [STR] }],
  ["стрсокрл", { returnType: STR, params: [STR] }],
  ["стрсокрп", { returnType: STR, params: [STR] }],
  ["сокрлп", { returnType: STR, params: [STR] }],
  ["сокрл", { returnType: STR, params: [STR] }],
  ["сокрп", { returnType: STR, params: [STR] }],
  ["стршаблон", { returnType: STR, params: [STR, arr(ANY)] }],
  ["максимум", { returnType: NUM, params: [NUM, NUM] }],
  ["минимум", { returnType: NUM, params: [NUM, NUM] }],
  ["цел", { returnType: NUM, params: [NUM] }],
  ["окр", { returnType: NUM, params: [NUM, NUM, NUM] }],
  ["запрос", { returnType: ANY, variadic: true }],
  ["новыйзапрос", { returnType: ANY, variadic: true }],
  ["датачисло", { returnType: NUM, variadic: true }],
  ["год", { returnType: NUM, params: [DATE] }],
  ["месяц", { returnType: NUM, params: [DATE] }],
  ["день", { returnType: NUM, params: [DATE] }],
  ["час", { returnType: NUM, params: [DATE] }],
  ["минута", { returnType: NUM, params: [DATE] }],
  ["секунда", { returnType: NUM, params: [DATE] }],
  ["добавитьмесяц", { returnType: DATE, params: [DATE, NUM] }],
  ["формат", { returnType: STR, params: [ANY, STR] }],
  ["тип", { returnType: TYPE, params: [STR] }],
  ["типзнч", { returnType: TYPE, params: [ANY] }],
  ["значениезаполнено", { returnType: BOOL, params: [ANY] }],
  ["этопредопределенноезначение", { returnType: BOOL, params: [ANY] }],
  ["пустаястрока", { returnType: BOOL }],
  ["пустаяссылка", { returnType: ANY, variadic: true }],
  ["сокрлп", { returnType: STR, params: [STR] }],
  ["вычислить", { returnType: ANY, params: [STR, ANY] }],
  ["выполнить", { returnType: UNDEF, params: [STR] }],
  ["описаниеошибки", { returnType: STR }],
  ["имякомпьютера", { returnType: STR }],
  ["имяпользователя", { returnType: STR }],
];
