// Подсказки при наборе (LSP completion): члены (`Числа.От…` → `Отобразить`,
// `Отфильтровать`), функции платформы и переменные модуля.

import type * as A from "../ast/nodes.js";
import * as T from "../types/types.js";
import { GLOBALS, methodsFor } from "../checker/platform.js";
import { canonicalMethodName, collectionKindOf } from "./method-names.js";
import { managerMembers, referenceMembers } from "./manager-methods.js";
import { PLATFORM_METHODS, PLATFORM_GLOBALS } from "../checker/platform-methods-data.js";
import { parse as parseSource } from "../parser/parser.js";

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
  const typeRuName = platformTypeNameOf(type);
  for (const [name, sig] of methodsFor(type)) {
    if (sig.property) {
      out.push({ label: name, kind: KIND_FIELD, detail: T.typeToString(sig.returnType) });
      continue;
    }
    const params = (sig.params ?? []).map((p) => T.typeToString(p)).join(", ");
    const ret = T.typeToString(sig.returnType);
    // Подписи методов — как в 1С (`Отобразить`, а не внутренний ключ).
    // Для объектов платформы — русское имя из синтакс-помощника
    // (`PLATFORM_METHODS`), с сохранением регистра (`НайтиСтроки`).
    const fromDoc = typeRuName ? platformMethodName(typeRuName, name) : null;
    const platformKind = platformKindOf(type);
    out.push({
      label: fromDoc ?? (kind || platformKind ? canonicalMethodName(kind ?? platformKind, name) ?? name : name),
      kind: KIND_METHOD,
      detail: `(${params}) → ${ret}`,
    });
  }
  // Поля структур и колонки строк таблицы значений — как свойства, в
  // исходном написании (methodsFor даёт ключи в нижнем регистре, поэтому
  // добавляем с `f.name`).
  if (type.kind === "Struct") {
    for (const f of type.fields.values()) {
      out.push({ label: f.name, kind: KIND_FIELD, detail: T.typeToString(f.type) });
    }
  }
  if (type.kind === "Collection" && type.name.toLowerCase() === "строкатаблицызначений" && type.columns) {
    for (const f of type.columns.fields.values()) {
      out.push({ label: f.name, kind: KIND_FIELD, detail: T.typeToString(f.type) });
    }
  }
  // Убираем дубли полей (ключ из methodsFor + исходное написание).
  const bySlug = new Map<string, CompletionItem>();
  for (const item of out) bySlug.set(item.label.toLowerCase(), item);
  return [...bySlug.values()];
}

/** Русское имя объекта платформы для типа (`Struct` → «Структура», `Collection «ТаблицаЗначений»` → «ТаблицаЗначений»). */
function platformTypeNameOf(type: T.Type): string | null {
  if (type.kind === "Struct") return "Структура";
  if (type.kind === "Collection" || type.kind === "Generic") {
    const raw = (type as { name?: string }).name ?? "";
    const ru = parseTitleRu(raw);
    if (PLATFORM_METHODS[ru]) return ru;
  }
  return null;
}

/** Вид объекта платформы по имени (`Запрос` → «запрос») — для канона имён. */
function platformKindOf(type: T.Type): string | null {
  if (type.kind === "Collection" || type.kind === "Generic") {
    const raw = parseTitleRu((type as { name?: string }).name ?? "");
    if (raw.toLowerCase() === "запрос") return "запрос";
  }
  return null;
}

/** Первая часть «Русское (English)» либо само имя. */
function parseTitleRu(title: string): string {
  const m = /^(.*?)\s*\(([^)]*)\)\s*$/.exec(title.trim());
  return m ? m[1]!.trim() : title.trim();
}

/** Каноническое русское имя метода из PLATFORM_METHODS (по нижнему ключу). */
function platformMethodName(typeRu: string, methodKey: string): string | null {
  const info = PLATFORM_METHODS[typeRu];
  if (!info) return null;
  const lower = methodKey.toLowerCase();
  for (const ru of Object.keys(info.methods)) {
    if (ru.toLowerCase() === lower) return ru;
  }
  return null;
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
  // Глобальные функции платформы: каноническое написание из синтакс-помощника
  // (`ТекущаяДата`, `НачалоМесяца`), иначе — с заглавной первой буквы.
  const platformLabel = new Map<string, string>();
  for (const ru of Object.keys(PLATFORM_GLOBALS)) platformLabel.set(ru.toLowerCase(), ru);
  for (const [key, sig] of GLOBALS) {
    if (key === "новый" || key === "неопределено") continue;
    add(platformLabel.get(key) ?? capitalize(key), KIND_FUNCTION, `(): ${T.typeToString(sig.returnType)}`);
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

const MANAGER_COLLECTIONS = ["справочники", "документы", "планыобмена"];

/**
 * Значение последнего присваивания `name = <выражение>` до позиции.
 * Присваивание — только в начале строки (после отступа): `Сообщить(Скл = …)`
 * в 1С не присваивание.
 */
function lastAssignmentValue(before: string, name: string): string | null {
  let value: string | null = null;
  for (const line of before.split("\n")) {
    const text = line.trim();
    const at = text.toLowerCase().indexOf(`${name.toLowerCase()} =`);
    if (at < 0) continue;
    const rest = text.slice(at + name.length + 1).trim();
    if (!rest.startsWith("=")) continue;
    const m = /^([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_.]*)/.exec(rest.slice(1).trim());
    if (m) value = m[1]!;
  }
  return value;
}

/** Позиция (0-based line/character) → смещение в тексте. */
function offsetOf(text: string, line: number, character: number): number {
  const lines = text.split("\n");
  let offset = 0;
  for (let i = 0; i < line && i < lines.length; i++) offset += (lines[i]?.length ?? 0) + 1;
  return offset + Math.min(character, lines[line]?.length ?? 0);
}

/**
 * Члены по тексту до курсора, когда тип приёмника в лёгком проходе
 * неизвестен (`Любой`), — путь менеджера конфигурации:
 *
 *   `С = Справочники.Склады.`                 → тип `СправочникСсылка.X`;
 *   `Склад = Справочники.Склады.НайтиПоНаименованию(…)` до курсора,
 *   затем обособленное `Склад.`               → те же члены.
 *
 * `null` — это не путь менеджера метаданных.
 */
export function managerPathItems(
  text: string,
  line: number,
  character: number,
  decls: readonly string[],
): CompletionItem[] | null {
  const offset = offsetOf(text, line, character);
  const before = text.slice(0, offset);

  // 1) Прямой путь до курсора: само имя коллекции (`Справочники.`) или
  //    менеджер (`Справочники.Склады.`).
  // Префикс набираемого объекта тоже учитывается: `Справочники.Скл|`.
  const direct = /(?<![A-Za-zА-Яа-яЁё0-9_.])([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*(?:\.[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)*)\.([A-Za-zА-Яа-яЁё_0-9]*)$/.exec(before);
  if (direct) {
    const prefix = direct[2] ?? "";
    const parts = direct[1]!.split(".");
    if (parts.length === 1 && MANAGER_COLLECTIONS.includes(parts[0]!.toLowerCase())) {
      // `Справочники.` / `Справочники.Скл` — объекты коллекции из деклараций.
      const objects = collectionObjects(parts[0]!.toLowerCase(), decls);
      const filtered = prefix ? objects.filter((o) => o.label.toLowerCase().startsWith(prefix.toLowerCase())) : objects;
      if (filtered.length > 0) return filtered;
      if (prefix === "" && objects.length > 0) return objects;
    }
    if (parts.length >= 2) {
      const object = parts.pop()!;
      const collection = parts.pop()!;
      if (MANAGER_COLLECTIONS.includes(collection.toLowerCase())) {
        return managerItems(`${collection}.${object}`, decls);
      }
    }
    // `ОбщегоНазначенияКлиентСервер.` — общий модуль: алиас-структура с
    // полями-функциями (`Тип X = Структура<{ Метод: (…) => … }>`) в декларах.
    if (parts.length === 1) {
      const mod = aliasStructItems(parts[0]!, prefix, decls);
      if (mod.length > 0) return mod;
    }
  }

  // 2) Переменная — приёмник-выражение (`Склад.`), назначенная от менеджера:
  //    `Склад = Справочники.Склады.НайтиПоНаименованию(…)`.
  const receiver = /(?<![A-Za-zА-Яа-яЁё0-9_.])([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)\.$/.exec(before);
  if (!receiver) return null;
  const name = receiver[1]!;
  const assigned = lastAssignmentValue(before, name);
  if (!assigned) return null;
  const parts = assigned.split(".");

  // 2а) `Справочники.X` (менеджер или его метод, возвращающий ссылку) —
  //     в декларациях он привязан к `XМенеджер`, но состав берём у ссылки.
  // Объект — последнее звено, которое есть среди объектов коллекции
  // (`Справочники.Склады.НайтиПоНаименованию` → `Склады`).
  const known = collectionObjectNames(decls);
  const objectIndex = parts.findIndex((p) => known.has(p.toLowerCase()));
  if (objectIndex > 0) {
    const collection0 = parts[objectIndex - 1]!;
    const object0 = parts[objectIndex]!;
    if (MANAGER_COLLECTIONS.includes(collection0.toLowerCase())) {
      // Члены ссылки + методы менеджера (без дублей).
      const ref = refMembers(collection0, object0, decls);
      const manager = managerItems(`${collection0}.${object0}`, decls);
      const merged = [...(ref ?? []), ...(manager ?? [])];
      const seen = new Set<string>();
      return merged.filter((i) => (seen.has(i.label.toLowerCase()) ? false : (seen.add(i.label.toLowerCase()), true)));
    }
  }

  // 2б) Функция модуля (`Склад = ПроверитьСклад(…)`): аннотация возврата
  //     в заголовке функции этого же файла.
  if (parts.length === 1) {
    const body = functionBodyReturns(text, parts[0]!);
    const ref = body && /^(СправочникСсылка|ДокументСсылка|ПланОбменаСсылка)\.(.+)$/iu.exec(body);
    if (!ref) return null;
    const key = `${ref[1]!.toLowerCase()}.${ref[2]!.trim().toLowerCase()}`;
    return refMembers(ref[1]!, ref[2]!, decls, key);
  }
  return null;
}

/**
 * Объекты типа метаданных в позиции аннотации: `СправочникСсылка.` →
 * `Номенклатура`, `Склады`, … (из `#1c СправочникСсылка.X = …` деклараций).
 * `prefix` — уже набранная часть имени объекта (`СправочникСсылка.Ном`).
 */
export function typeObjectItems(typePrefix: string, prefix: string, decls: readonly string[]): CompletionItem[] {
  const want = `${typePrefix.toLowerCase()}.`;
  const seen = new Set<string>();
  const out: CompletionItem[] = [];
  for (const decl of decls) {
    for (const line of decl.split("\n")) {
      const m = /^\s*#1c\s+([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*\.[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)\s*=/u.exec(line);
      if (!m) continue;
      const key = m[1]!;
      if (!key.toLowerCase().startsWith(want)) continue;
      const name = key.slice(key.indexOf(".") + 1);
      const low = name.toLowerCase();
      if (seen.has(low)) continue;
      if (prefix && !low.startsWith(prefix.toLowerCase())) continue;
      seen.add(low);
      out.push({ label: name, kind: KIND_VARIABLE, detail: typePrefix });
    }
  }
  out.sort((a, b) => a.label.localeCompare(b.label, "ru"));
  return out;
}

/** Имена объектов коллекций из деклараций (`Справочники.X` → `x`). */
function collectionObjectNames(decls: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const decl of decls) {
    for (const line of decl.split("\n")) {
      const m = /^\s*#1c\s+(?:Справочники|Документы|ПланыОбмена)\.([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)\s*=/iu.exec(line);
      if (m) out.add(m[1]!.toLowerCase());
    }
  }
  return out;
}

/** Объекты коллекции менеджеров (`Справочники.` → `Склады`, `Валюты`, …). */
function collectionObjects(collection: string, decls: readonly string[]): CompletionItem[] {
  const seen = new Set<string>();
  const out: CompletionItem[] = [];
  for (const decl of decls) {
    for (const line of decl.split("\n")) {
      // `#1c Справочники.Склады = СкладыМенеджер;`
      const m = /^\s*#1c\s+(?:Справочники|Документы|ПланыОбмена)\.([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)\s*=/iu.exec(line);
      if (!m) continue;
      if (line.toLowerCase().indexOf(`${collection}.`) < 0) continue;
      const name = m[1]!;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ label: name, kind: KIND_VARIABLE, detail: "менеджер" });
    }
  }
  out.sort((a, b) => a.label.localeCompare(b.label, "ru"));
  return out;
}

/** Члены ссылки на объект (`СправочникСсылка.X`): реквизиты и методы. */
function refMembers(prefix: string, objectName: string, decls: readonly string[], key?: string): CompletionItem[] | null {
  const refPrefix =
    prefix.toLowerCase() === "документы"
      ? "документссылка"
      : prefix.toLowerCase() === "планыобмена"
        ? "планобменассылка"
        : "справочникссылка";
  const members = referenceMembers(
    key ?? `${refPrefix}.${objectName.trim().toLowerCase()}`.replace(/\s+/g, ""),
    decls,
  );
  if (!members) return null;
  return [...members].map(([name, type]) => ({
    label: name,
    kind: type.kind === "Function" ? KIND_METHOD : KIND_FIELD,
    detail: T.typeToString(type),
  }));
}

/**
 * Тело функции файла: возвращаемое выражение (`Возврат Справочники.X.…` или
 * `Возврат Х;`). Для `Возврат Справочники.X.Метод(…)` возвращаем
 * `СправочникСсылка.X` — его члены и нужны подсказкам.
 */
function functionBodyReturns(text: string, name: string): string | null {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const start = new RegExp(`(?:^|[\\n])[ \\t]*(?:&[^\\n]+\\n[ \\t]*)*Функция\\s+${esc}\\s*\\(`, "iu").exec(text);
  if (!start) return null;
  const tail = text.slice(start.index);
  const end = /(?:^|[\\n])[ \\t]*КонецФункции/iu.exec(tail);
  const body = tail.slice(0, end ? end.index : tail.length);
  const ret = /Возврат\s+(?:([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*(?:\.[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)*))\s*[;(]?/iu.exec(body);
  if (!ret) return null;
  const expr = ret[1]!;
  const manager = /^(Справочники|Документы|ПланыОбмена)\.([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)(?:\.|$)/iu.exec(expr);
  if (!manager) return null;
  const prefix = manager[1]!.toLowerCase() === "документы"
    ? "ДокументСсылка"
    : manager[1]!.toLowerCase() === "планыобмена"
      ? "ПланОбменаСсылка"
      : "СправочникСсылка";
  return `${prefix}.${manager[2]!}`;
}

/** Стандартные методы менеджера + модуль менеджера (по `managerMembers`). */
function managerItems(platformKey: string, decls: readonly string[]): CompletionItem[] | null {
  const members = managerMembers(platformKey, decls);
  if (!members) return null;
  return [...members].map(([key, type]) => {
    const label = (type as { label?: string }).label ?? key;
    const params = type.kind === "Function" ? (type.params ?? []).map((p) => T.typeToString(p)).join(", ") : "";
    const ret = type.kind === "Function" ? T.typeToString(type.returnType) : T.typeToString(type);
    return { label, kind: KIND_METHOD, detail: `(${params}) → ${ret}` };
  });
}

/**
 * Члены алиаса-структуры из деклараций (`Тип X = Структура<{ Метод: (…) => … }>`):
 * общие модули (`ОбщегоНазначенияКлиентСервер.`) и прочие типы-структуры
 * в позиции значения.
 */
function aliasStructItems(name: string, prefix: string, decls: readonly string[]): CompletionItem[] {
  const want = name.toLowerCase();
  for (const text of decls) {
    let file: A.SourceFile;
    try {
      file = parseSource("<decls>", text).file;
    } catch {
      continue;
    }
    for (const item of file.items) {
      if (item.kind !== "TypeAliasDecl") continue;
      if (item.name.toLowerCase() !== want) continue;
      if (item.type.kind !== "StructType") continue;
      const out: CompletionItem[] = [];
      for (const f of item.type.fields) {
        if (prefix && !f.name.toLowerCase().startsWith(prefix.toLowerCase())) continue;
        if (f.type.kind === "FuncType") {
          const params = f.type.params.map((p) => typeText(p)).join(", ");
          out.push({ label: f.name, kind: KIND_METHOD, detail: `(${params}) → ${typeText(f.type.returnType)}` });
        } else {
          out.push({ label: f.name, kind: KIND_FIELD, detail: typeText(f.type) });
        }
      }
      return out;
    }
  }
  return [];
}

/** Текст TypeExpr для подписи подсказки (`Любой`, `Структура<…>`). */
function typeText(te: A.TypeExpr): string {
  switch (te.kind) {
    case "NamedType":
      return te.parts.join(".");
    case "GenericType":
      return `${typeText(te.name)}<${te.args.map(typeText).join(", ")}>`;
    case "UnionType":
      return te.members.map(typeText).join(" | ");
    case "FuncType":
      return `(${te.params.map(typeText).join(", ")}) => ${typeText(te.returnType)}`;
    case "StructType":
      return "Структура";
  }
}

/** Имена, объявленные в модуле: процедуры/функции, параметры и локальные. */
export function moduleNames(file: A.SourceFile, at: number): CompletionItem[] {
  const out: CompletionItem[] = [];
  const seen = new Set<string>();
  const add = (label: string, kind: number, detail: string): void => {
    const key = label.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ label, kind, detail });
  };
  for (const item of file.items) {
    if (item.kind === "FunctionDecl" || item.kind === "ProcedureDecl") {
      out.push({
        label: item.name,
        kind: item.kind === "FunctionDecl" ? KIND_FUNCTION : KIND_METHOD,
        detail: item.kind === "FunctionDecl" ? "функция" : "процедура",
      });
      seen.add(item.name.toLowerCase());
    }
    // Глобальные `Перем X, Y;` уровня модуля.
    if (item.kind === "LegacyVarDecl") {
      for (const n of item.names) add(n, KIND_VARIABLE, "переменная");
    }
    if (item.kind !== "FunctionDecl" && item.kind !== "ProcedureDecl") continue;
    if (!(item.span.start.offset <= at && at <= item.span.end.offset)) continue;
    for (const p of item.params) add(p.name, KIND_VARIABLE, p.type ? "параметр" : "параметр");
    // Локальные переменные текущей процедуры/функции, объявленные до курсора:
    // `Имя: Тип`, `Имя = …`, переменные циклов `Для …`/`Для Каждого …`.
    const visit = (stmts: A.Statement[]): void => {
      for (const s of stmts) {
        if (s.span.start.offset > at) break;
        if (s.kind === "VarDeclStatement") add(s.name, KIND_VARIABLE, "переменная");
        else if (s.kind === "LegacyVarDecl") for (const n of s.names) add(n, KIND_VARIABLE, "переменная");
        else if (s.kind === "AssignStatement" && s.target.kind === "NameExpression") {
          add(s.target.name, KIND_VARIABLE, "переменная");
        } else if (s.kind === "ForStatement" || s.kind === "ForEachStatement") {
          add(s.variable, KIND_VARIABLE, "переменная");
        }
        if (s.kind === "IfStatement") {
          for (const b of s.branches) visit(b.body);
          if (s.elseBody) visit(s.elseBody);
        } else if (s.kind === "TryStatement") {
          visit(s.tryBody);
          visit(s.catchBody);
        } else if (s.kind === "WhileStatement" || s.kind === "ForStatement" || s.kind === "ForEachStatement") {
          visit(s.body);
        } else if (s.kind === "NestedRoutine") {
          visit(s.routine.body);
        }
      }
    };
    visit(item.body);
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


/** Члены типа метаданных по привязке `#1c` (для тестов подсказок). */
export function referenceItems(platformKey: string, decls: readonly string[]): CompletionItem[] {
  const members = referenceMembers(platformKey.toLowerCase(), decls);
  return members ? [...members].map(([name, type]) => ({ label: name, kind: KIND_FIELD, detail: T.typeToString(type) })) : [];
}
