// Подсказки при наборе (LSP completion): члены (`Числа.От…` → `Отобразить`,
// `Отфильтровать`), функции платформы и переменные модуля.

import type * as A from "../ast/nodes.js";
import * as T from "../types/types.js";
import { GLOBALS, methodsFor } from "../checker/platform.js";
import { canonicalMethodName, collectionKindOf } from "./method-names.js";

export interface CompletionItem {
  label: string;
  kind: number;
  detail?: string;
}

// LSP CompletionItemKind
const KIND_METHOD = 2;
const KIND_FUNCTION = 3;
const KIND_VARIABLE = 6;
const KIND_FIELD = 5;
const KIND_VARIANT = 12;

/** Имя перед курсором: `Числа.От|` → `{ object: "Числа", prefix: "От" }`. */
export function memberPrefixAt(
  source: string,
  offset: number,
): { object: string; prefix: string } | null {
  const before = source.slice(0, offset);
  // `Имя.Часть` в идентификаторе; ищем последнюю `.`
  const m = /([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)\.([A-Za-zА-Яа-яЁё_0-9]*)$/.exec(before);
  if (!m) return null;
  return { object: m[1]!, prefix: m[2]! };
}

/** Члены типа объекта: методы (с сигнатурой в `detail`) и свойства. */
export function membersOf(type: T.Type): CompletionItem[] {
  const out: CompletionItem[] = [];
  const kind = collectionKindOf(type);
  for (const [name, sig] of methodsFor(type)) {
    if (sig.property) {
      out.push({ label: name, kind: KIND_FIELD, detail: T.typeToString(sig.returnType) });
      continue;
    }
    const params = (sig.params ?? []).map((p) => T.typeToString(p)).join(", ");
    const ret = T.typeToString(sig.returnType);
    // Подписи методов — как в 1С (`Отобразить`, а не внутренний ключ).
    out.push({
      label: kind ? canonicalMethodName(kind, name) ?? name : name,
      kind: KIND_METHOD,
      detail: `(${params}) → ${ret}`,
    });
  }
  // Поля структур — как свойства, в исходном написании (methodsFor даёт
  // ключи в нижнем регистре, поэтому добавляем с `f.name`).
  if (type.kind === "Struct") {
    for (const f of type.fields.values()) {
      out.push({ label: f.name, kind: KIND_FIELD, detail: T.typeToString(f.type) });
    }
  }
  // Убираем дубли полей (ключ из methodsFor + исходное написание).
  const bySlug = new Map<string, CompletionItem>();
  for (const item of out) bySlug.set(item.label.toLowerCase(), item);
  return [...bySlug.values()];

  return out;
}

/**
 * Идентификатор, который набирается перед курсором: `Чис|` → `Чис`.
 * Для имён верхнего уровня (без точки) — по нему фильтруются переменные и
 * функции модуля.
 */
export function wordPrefixAt(source: string, offset: number): string {
  const m = /([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)$/.exec(source.slice(0, offset));
  return m ? m[1]! : "";
}

/**
 * Имена без точки: глобальные функции платформы (`СтрДлина`, `Сообщить`),
 * коллекции метаданных (`Справочники`, `Документы`), типы (`Новый …`) и
 * процедуры/функции модуля. Возвращает только имена с подходящим префиксом.
 */
export function globalNames(prefix: string): CompletionItem[] {
  const p = prefix.toLowerCase();
  const out: CompletionItem[] = [];
  const seen = new Set<string>();
  const add = (label: string, kind: number, detail?: string): void => {
    const key = label.toLowerCase();
    if (seen.has(key) || !key.startsWith(p)) return;
    seen.add(key);
    out.push({ label, kind, detail });
  };
  // Глобальные функции платформы (каноническое написание — с заглавной).
  for (const [key, sig] of GLOBALS) {
    if (key === "новый" || key === "неопределено") continue;
    add(capitalize(key), KIND_FUNCTION, `(): ${T.typeToString(sig.returnType)}`);
  }
  // Коллекции метаданных: `Справочники`, `Документы`, `Перечисления`, …
  for (const name of ["Справочники", "Документы", "Перечисления", "РегистрыСведений", "РегистрыНакопления"]) {
    add(name, KIND_VARIABLE, "менеджеры");
  }
  // Встроенные типы — для `Новый …` и аннотаций.
  for (const name of [
    "Массив", "Соответствие", "Структура", "ТаблицаЗначений", "ДеревоЗначений",
    "Запрос", "Строка", "Число", "Булево", "Дата", "Файл", "ТекстовыйДокумент",
  ]) {
    add(name, KIND_VARIABLE, "тип");
  }
  // Значения 1С — как в коде пишут: `Истина`, `Неопределено`, `NULL`.
  for (const name of ["Истина", "Ложь", "Неопределено", "NULL", "Новый"]) {
    add(name, KIND_VARIANT ?? KIND_VARIABLE);
  }
  return out;
}

function capitalize(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Имена, объявленные в модуле: процедуры/функции, параметры и локальные. */
export function moduleNames(file: A.SourceFile, at: number): CompletionItem[] {
  const out: CompletionItem[] = [];
  for (const item of file.items) {
    if (item.kind === "FunctionDecl" || item.kind === "ProcedureDecl") {
      out.push({
        label: item.name,
        kind: item.kind === "FunctionDecl" ? KIND_FUNCTION : KIND_METHOD,
        detail: item.kind === "FunctionDecl" ? "функция" : "процедура",
      });
    }
    if (item.kind !== "FunctionDecl" && item.kind !== "ProcedureDecl") continue;
    if (!(item.span.start.offset <= at && at <= item.span.end.offset)) continue;
    for (const p of item.params) {
      out.push({ label: p.name, kind: KIND_VARIABLE, detail: p.type ? "параметр" : "параметр" });
    }
  }
  return out;
}

/** Фильтр по префиксу (без учёта регистра), без повторов метки. */
export function filterByPrefix(items: CompletionItem[], prefix: string): CompletionItem[] {
  const p = prefix.toLowerCase();
  const seen = new Set<string>();
  const out: CompletionItem[] = [];
  for (const it of items) {
    if (!it.label.toLowerCase().startsWith(p)) continue;
    const key = it.label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(it);
  }
  return out;
}

