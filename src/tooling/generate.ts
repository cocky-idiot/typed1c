#!/usr/bin/env node
// Generator of Typed BSL declarations (.tsl) from a 1C configuration dump.
//
// Parses the XML metadata produced by "Выгрузить конфигурацию в файлы"
// (Catalog/Document/... .xml files, v8.1c.ru/8.3/MDClasses), and the out-of-
// context ManagerModule.bsl of each object. Emits:
//   * `Тип <Объект>Менеджер = <Объект>.Менеджер;` aliases;
//   * `Тип Параметры<Объект> = Структура<{ ... }>;` for parameter structures
//     discovered from parameter `.Свойство` reads;
//   * `Процедура/Функция` signatures of the EXPORTed routines.
//
// The generator does not require the code-index daemon: XML is the source of
// truth for metadata, the module text for signals. It is fine to run it over
// a specific object subtree with `--kind` / `--only`.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { baseTableColumns, virtualTables } from "./virtual-tables.js";

// ===== declaration model =====

export type TypeSpec =
  | { kind: "primitive"; type: "Строка" | "Число" | "Булево" | "Дата" | "Неопределено" | "Null" | "Тип" }
  | { kind: "ref"; ref: string }
  | { kind: "dynamic" }
  | { kind: "union"; members: TypeSpec[] };

export interface AttributeDecl {
  name: string;
  type: TypeSpec;
  tabularParts: string[];
  /** Ресурс с суммированием по времени (`<Ресурс>Summ`) — влияет на имена в ВТ. */
  balance?: boolean;
}

export interface ParamDecl {
  name: string;
  /** 1C `Знач` parameter (passed by value). */
  byValue: boolean;
  defaultValue: string | null;
  type: TypeSpec | null;
}

export interface RoutineDecl {
  name: string;
  isFunction: boolean;
  params: ParamDecl[];
  returnType: TypeSpec | null;
  export: boolean;
}

export interface ParameterStructDecl {
  name: string;
  fields: { name: string; optional: boolean; type: TypeSpec | null }[];
}

export interface ObjectDecl {
  name: string;
  kind: string;
  synonyms: { ru: string; en: string };
  attributes: AttributeDecl[];
  tabularSections: { name: string; attributes: AttributeDecl[] }[];
  managerModulePath: string | null;
  routines: RoutineDecl[];
  parameterStructs: ParameterStructDecl[];
  /** Значения перечисления (для `Перечисления.X.Значение`). */
  enumValues?: string[];
  /** Регистр: тип накопления (`Balance`/`Turnovers`) или периодичность сведений. */
  register?: RegisterInfo;
}

/** Данные регистра, нужные для виртуальных таблиц в запросах. */
export interface RegisterInfo {
  /** `AccumulationRegisters` / `InformationRegisters`. */
  kind: ConfigKind;
  /** Накопительный: `Balance` (остатки) или `Turnovers` (обороты). */
  balance?: boolean;
  /** Сведений: периодичность (`Day`, `Second`, …) или `null` (непериодический). */
  periodicity: string | null;
  dimensions: AttributeDecl[];
  resources: AttributeDecl[];
}

// ===== XML helpers =====

const KINDS = [
  "Catalogs",
  "Documents",
  "ExchangePlans",
  "ChartOfCharacteristicTypes",
  "Enums",
  "AccumulationRegisters",
  "InformationRegisters",
  "CommonModules",
] as const;
export type ConfigKind = (typeof KINDS)[number];

/** Экспорт для вспомогательных инструментов (query-model). */
export function block(xml: string, tag: string): string | null {
  const re = new RegExp(`<${tag}[\\s>]`);
  const open = re.exec(xml);
  if (!open) return null;
  const start = open.index;
  const openTagEnd = xml.indexOf(">", start);
  if (openTagEnd < 0) return null;
  // Self-closing element: `<tag ... />`.
  if (xml[openTagEnd - 1] === "/") return xml.slice(start, openTagEnd + 1);
  const closeTag = `</${tag}>`;
  let depth = 1;
  let i = openTagEnd + 1;
  let firstClose = -1;
  while (i < xml.length) {
    const nextOpen = xml.indexOf(`<${tag}`, i);
    const nextClose = xml.indexOf(closeTag, i);
    if (nextClose < 0) break;
    if (nextOpen >= 0 && nextOpen < nextClose) {
      const endOfOpen = xml.indexOf(">", nextOpen);
      if (endOfOpen >= 0) {
        if (xml[endOfOpen - 1] !== "/") depth++;
        i = endOfOpen + 1;
        continue;
      }
    }
    depth--;
    if (depth === 0) {
      firstClose = nextClose + closeTag.length;
      break;
    }
    i = nextClose + closeTag.length;
  }
  return firstClose >= 0 ? xml.slice(start, firstClose) : null;
}

function propName(xml: string): string | null {
  const m = xml.match(/<Name>([^<]*)<\/Name>/);
  return m ? decodeEntities(m[1]!.trim()) : null;
}

function synonym(xml: string): string | null {
  const syn = block(xml, "Synonym");
  if (!syn) return null;
  const item = syn.match(/<v8:item>[\s\S]*?<v8:lang>ru<\/v8:lang>[\s\S]*?<v8:content>([^<]*)<\/v8:content>/);
  return item ? decodeEntities(item[1]!.trim()) : null;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Resolve the 1C v8:Type value(s) of a metadata element to a TypeSpec. */
function parseV8Type(elementXml: string): TypeSpec {
  const typeBlock = block(elementXml, "Type");
  if (!typeBlock) return { kind: "dynamic" };
  const refs = [...typeBlock.matchAll(/<v8:Type>([^<]*)<\/v8:Type>/g)].map((m) => m[1]!.trim());
  const specs = refs.map(typeFrom1C);
  if (specs.length === 0) return { kind: "dynamic" };
  const unique = dedupeSpecs(specs);
  return unique.length === 1 ? unique[0]! : { kind: "union", members: unique };
}

function typeFrom1C(qname: string): TypeSpec {
  const primitiveByXsd: Record<string, TypeSpec> = {
    "xs:string": { kind: "primitive", type: "Строка" },
    "xs:decimal": { kind: "primitive", type: "Число" },
    "xs:integer": { kind: "primitive", type: "Число" },
    "xs:boolean": { kind: "primitive", type: "Булево" },
    "xs:dateTime": { kind: "primitive", type: "Дата" },
  };
  const prim = primitiveByXsd[qname];
  if (prim) return prim;
  if (qname.startsWith("xs:")) return { kind: "dynamic" };
  const refMatch = qname.match(/^(?:cfg:)?([A-Za-zА-Яа-яЁё]+)Ref\.(.+)$/);
  if (refMatch) return { kind: "ref", ref: `${refMatch[1]}.${refMatch[2]}` };
  const m = qname.match(/^(?:cfg:)?([A-Za-zА-Яа-яЁё]+)(?:\.(.+))?$/);
  if (m) return { kind: "ref", ref: m[2] ? `${m[1]}.${m[2]}` : m[1]! };
  return { kind: "dynamic" };
}

function dedupeSpecs(specs: TypeSpec[]): TypeSpec[] {
  const seen = new Set<string>();
  const out: TypeSpec[] = [];
  for (const s of specs) {
    const k = JSON.stringify(s);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s);
  }
  return out;
}

/**
 * Значения перечисления (`<EnumValue><Properties><Name>…`). Для перечисления
 * поля реквизитов не выгружаются; объявлением будет `ПеречислениеXЗначение`.
 */
function parseEnumValues(root: string): string[] {
  const child = block(root, "ChildObjects");
  if (!child) return [];
  const out: string[] = [];
  for (const m of child.matchAll(/<EnumValue\b[\s\S]*?<\/EnumValue>/g)) {
    const props = block(m[0], "Properties") ?? m[0];
    const nameMatch = props.match(/<Name>([^<]*)<\/Name>/);
    if (nameMatch) out.push(nameMatch[1]!.trim());
  }
  return out;
}

/**
 * Поля значений перечисления: `Наименование` (синоним) и `Имя` (идентификатор).
 * Сами значения доступны как члены `Перечисление.X.Значение`, а конкретное
 * значение — `Перечисление.X.Значение.Имя` в коде. Для проверки типов нам
 * достаточно знать, что у значения есть `Имя` и `Наименование`.
 */
function enumAttributes(_values: string[]): AttributeDecl[] {
  return [
    { name: "Имя", type: { kind: "primitive", type: "Строка" }, tabularParts: [] },
    { name: "Наименование", type: { kind: "primitive", type: "Строка" }, tabularParts: [] },
  ];
}

/**
 * Данные регистра для виртуальных таблиц: `<Dimensions>`/`<Resources>` —
 * прямые дети `ChildObjects` регистра (отдельно от `<Attributes>`).
 */
function registerInfoOf(kind: string, root: string, allAttributes: AttributeDecl[]): RegisterInfo | undefined {
  if (kind !== "AccumulationRegisters" && kind !== "InformationRegisters") return undefined;
  // В XML регистра измерения/ресурсы — не в `<ChildObjects>`, а прямыми
  // элементами `<Dimension>`/`<Resource>`.
const scope = root;
  const dimensionNames = new Set(
    [...scope.matchAll(/<Dimension\b[\s\S]*?<\/Dimension>/g)].map((m) => propName(m[0]!)).filter((n): n is string => !!n),
  );
  const resourceNames = new Set(
    [...scope.matchAll(/<Resource\b[\s\S]*?<\/Resource>/g)].map((m) => propName(m[0]!)).filter((n): n is string => !!n),
  );
  const dimensions = allAttributes.filter((a) => dimensionNames.has(a.name));
  const resources = allAttributes.filter((a) => resourceNames.has(a.name));
  if (kind === "AccumulationRegisters") {
    return {
      kind,
      balance: simpleProperty(root, "RegisterType") !== "Turnovers",
      periodicity: null,
      dimensions,
      resources,
    };
  }
  const periodicity = simpleProperty(root, "InformationRegisterPeriodicity");
  return {
    kind,
    periodicity: periodicity && periodicity !== "Nonperiodical" ? periodicity : null,
    dimensions,
    resources,
  };
}

function isRegisterKind(kind: string): boolean {
  return kind === "AccumulationRegisters" || kind === "InformationRegisters";
}

/**
 * Поля регистра: `<Dimension>`, `<Resource>`, `<Attribute>` — прямые элементы
 * в корне XML (не в `<ChildObjects>`, как у справочников и документов).
 */
function parseDirectFieldBlocks(root: string): AttributeDecl[] {
  const out: AttributeDecl[] = [];
  for (const tag of ["Dimension", "Resource", "Attribute"]) {
    for (const m of root.matchAll(new RegExp(`<${tag} [^>]*>[\\s\\S]*?</${tag}>`, "g"))) {
      const chunk = m[0]!;
      const name = propName(chunk);
      if (!name) continue;
      // У ресурсов в конфигураторе виден флажок «Суммировать» (Balance).
      const noBalance = /<Balance>false<\/Balance>/.test(chunk) || /<NoBalance>true<\/NoBalance>/.test(chunk);
      out.push(
        tag === "Resource"
          ? { name, type: parseV8Type(chunk), tabularParts: [], balance: !noBalance }
          : { name, type: parseV8Type(chunk), tabularParts: [] },
      );
    }
  }
  return out;
}

/** Прямые дочерние блоки `<Tag …>…</Tag>` вне вложенных одноимённых. */
function childObjects(container: string, tag: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<${tag}\\b[\\s\\S]*?</${tag}>`, "g");
  for (const m of container.matchAll(re)) out.push(m[0]);
  return out;
}

/** Простое свойство вида `<Name>value</Name>` (не внутри вложенных блоков). */
function simpleProperty(xml: string, name: string): string | null {
  const props = block(xml, "Properties") ?? xml;
  const m = new RegExp(`<${name}>([^<]*)</${name}>`).exec(props);
  return m ? m[1]!.trim() : null;
}

function parseAttributes(container: string | null): AttributeDecl[] {
  if (!container) return [];
  const child = block(container, "ChildObjects");
  if (!child) return [];
  const out: AttributeDecl[] = [];
  // Direct (top-level) `<Attribute>` children only; nested ones belong to
  // tabular sections and are handled by `parseTabularSections`.
  const re = /<Attribute\b[\s\S]*?<\/Attribute>/g;
  let depth = 0;
  let i = 0;
  while (i < child.length) {
    if (child.startsWith("<TabularSection", i)) depth++;
    else if (child.startsWith("</TabularSection>", i)) depth--;
    const m = child.slice(i).match(/^<Attribute\b[\s\S]*?<\/Attribute>/);
    if (depth === 0 && m) {
      const chunk = m[0];
      const name = propName(chunk);
      if (name) {
        out.push({ name, type: parseV8Type(chunk), tabularParts: tabularSectionsOf(chunk) });
      }
      i += chunk.length;
      re.lastIndex = 0;
      continue;
    }
    i++;
  }
  return out;
}

function tabularSectionsOf(chunk: string): string[] {
  const out: string[] = [];
  for (const m of chunk.matchAll(/<TabularSection\b[\s\S]*?<\/TabularSection>/g)) {
    const n = propName(m[0]);
    if (n) out.push(n);
  }
  return out;
}

function parseTabularSections(root: string): { name: string; attributes: AttributeDecl[] }[] {
  const child = block(root, "ChildObjects");
  if (!child) return [];
  const out: { name: string; attributes: AttributeDecl[] }[] = [];
  for (const m of child.matchAll(/<TabularSection\b[\s\S]*?<\/TabularSection>/g)) {
    const chunk = m[0];
    const name = propName(chunk);
    if (!name) continue;
    const cols = parseAttributes(chunk);
    out.push({ name, attributes: cols });
  }
  return out;
}

// ===== module scanning =====

const ROUTINE_RE = /^[ \t]*(Функция|Процедура)\s+([^\s(]+)\s*\(([^)]*)\)[^\n]*Экспорт/gim;

export interface ScanResult {
  routines: RoutineDecl[];
  parameterStructs: ParameterStructDecl[];
  /** Значения перечисления (для `Перечисления.X.Значение`). */
  enumValues?: string[];
}

export function scanModule(text: string): ScanResult {
  const routines: RoutineDecl[] = [];
  const structFields = new Map<string, Set<string>>();

  for (const m of text.matchAll(ROUTINE_RE)) {
    const isFunction = m[1]!.toLowerCase() === "функция";
    const name = m[2]!;
    const params: ParamDecl[] = splitParamsBalanced(text, m).map((raw) => {
      const { name, byValue, defaultValue } = parseParam(raw);
      if (/Параметр/i.test(name)) structFields.set(name, structFields.get(name) ?? new Set());
      return { name, byValue, defaultValue, type: null };
    });
    routines.push({ name, isFunction, params, returnType: null, export: true });
  }

  for (const [pname, fields] of structFields) {
    const re = new RegExp(`(?<!\\w)${escapeRe(pname)}\\.([A-Za-zА-Яа-яЁё_](?:[A-Za-zА-Яа-яЁё0-9_])*)`, "g");
    for (const m of text.matchAll(re)) fields.add(m[1]!);
  }

  const parameterStructs: ParameterStructDecl[] = [];
  for (const [pname, fields] of structFields) {
    if (fields.size === 0) continue;
    parameterStructs.push({
      name: pname,
      fields: [...fields].sort().map((f) => ({ name: f, optional: true, type: null })),
    });
  }
  return { routines, parameterStructs };
}

/**
 * Signature argument texts, split on top-level commas. Handles nested
 * parentheses and angle brackets in default values (e.g. `Новый Массив(1)`).
 */
function splitParams(raw: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (c === "(" || c === "[" || c === "<") depth++;
    else if (c === ")" || c === "]" || c === ">") depth--;
    else if (c === "," && depth === 0) {
      out.push(raw.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = raw.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

/**
 * Extract the raw argument list of a routine signature, balancing parentheses
 * so that default values like `Новый Массив(1)` or nested calls do not break
 * the match.
 */
function splitParamsBalanced(text: string, m: RegExpMatchArray): string[] {
  const header = m[0];
  const name = m[2]!;
  const nameIdx = header.indexOf(name);
  const open = text.indexOf("(", m.index! + nameIdx + name.length);
  if (open < 0) return [];
  let depth = 0;
  let end = -1;
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) return [];
  return splitParams(text.slice(open + 1, end));
}

/** Parse `[Знач] Имя [= Default]` into its parts. */
function parseParam(raw: string): { name: string; byValue: boolean; defaultValue: string | null } {
  let rest = raw.trim();
  let byValue = false;
  if (/^Знач\s/i.test(rest)) {
    byValue = true;
    rest = rest.replace(/^Знач\s+/i, "");
  }
  const [namePart, defaultValue] = splitDefault(rest);
  return { name: namePart.trim(), byValue, defaultValue: defaultValue?.trim() ?? null };
}

function splitDefault(p: string): [string, string | null] {
  let depth = 0;
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "=" && depth === 0) return [p.slice(0, i), p.slice(i + 1)];
  }
  return [p, null];
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ===== object loading =====

export interface LoadOptions {
  configDir: string;
  kinds?: ConfigKind[];
  /** Only objects whose name matches this regex (case-insensitive). */
  only?: RegExp;
  limit?: number;
}

export function loadObjects(opts: LoadOptions): ObjectDecl[] {
  const kinds = opts.kinds ?? KINDS;
  const out: ObjectDecl[] = [];
  for (const kind of kinds) {
    const dir = join(opts.configDir, kind);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir)) {
      if (opts.limit !== undefined && out.length >= opts.limit) return out;
      const xmlPath = join(dir, `${entry}.xml`);
      if (!existsSync(xmlPath)) continue;
      const obj = loadObject(opts.configDir, kind, entry, xmlPath);
      if (!obj) continue;
      if (opts.only && !opts.only.test(obj.name)) continue;
      out.push(obj);
    }
  }
  return out;
}

export function loadObject(configDir: string, kind: string, dirName: string, xmlPath: string): ObjectDecl | null {
  let xml: string;
  try {
    xml = readFileSync(xmlPath, "utf8");
  } catch {
    return null;
  }
  const root = block(xml, kind.slice(0, -1)) ?? xml;
  const name = propName(root);
  if (!name) return null;
  const objectDir = join(configDir, kind, dirName);
  // Общий модуль: `CommonModules/<Имя>/Ext/Module.bsl` (или `Module.bsl`),
  // у остальных видов — модуль менеджера.
  const isCommonModule = kind.toLowerCase() === "commonmodules";
  const managerModulePath =
    (isCommonModule
      ? [join(objectDir, "Ext", "Module.bsl"), join(objectDir, "Module.bsl")]
      : [join(objectDir, "Ext", "ManagerModule.bsl"), join(objectDir, "ManagerModule.bsl")]
    ).find((p) => existsSync(p)) ?? null;
  const attributes =
    kind.toLowerCase() === "enums"
      ? enumAttributes(parseEnumValues(root))
      : isRegisterKind(kind)
        ? parseDirectFieldBlocks(root)
        : parseAttributes(root);
  // Пользовательские реквизиты дополняем стандартными (Наименование, Код,
  // Дата, Номер) — они есть у каждого объекта, но в XML только настраиваются.
  const withStandard = isRegisterKind(kind) || kind.toLowerCase() === "enums"
    ? attributes
    : [...standardAttributesOf(kind, root), ...attributes];
  const obj: ObjectDecl = {
    name,
    kind,
    synonyms: { ru: synonym(root) ?? name, en: name },
    attributes: withStandard,
    enumValues: kind.toLowerCase() === "enums" ? parseEnumValues(root) : undefined,
    tabularSections: parseTabularSections(root),
    managerModulePath,
    routines: [],
    parameterStructs: [],
    register: registerInfoOf(kind, root, withStandard),
  };
  if (managerModulePath) {
    const scan = scanModule(readFileSync(managerModulePath, "utf8"));
    obj.routines = scan.routines;
    obj.parameterStructs = scan.parameterStructs;
  }
  return obj;
}

// ===== rendering =====

export interface RenderOptions {
  /** Emit `<Объект>Менеджер` aliases. */
  managerAliases?: boolean;
  /** Emit comments listing metadata (synonym, attributes). */
  notes?: boolean;
}

export function renderDeclarations(objects: ObjectDecl[], options: RenderOptions = {}): string {
  const managerAliases = options.managerAliases !== false;
  const notes = options.notes !== false;
  // Одноимённые объекты бывают в разных видах (справочник и перечисление):
  // при коллизии псевдонимов добавляем вид к имени.
  knownObjectNames = new Set(objects.map((o) => o.name.toLowerCase()));
  const aliasCount = new Map<string, number>();
  for (const o of objects) {
    const k = o.name.toLowerCase();
    aliasCount.set(k, (aliasCount.get(k) ?? 0) + 1);
  }
  mapsRefs = [];
  const out: string[] = [
    "// Сгенерировано Typed BSL (tsl decls) из выгрузки метаданных конфигурации.",
    "// Не редактировать вручную — перегенерируется.",
    "",
  ];
  for (const obj of objects) {
    out.push(`// ${obj.kind}.${obj.name}${notes ? ` — ${obj.synonyms.ru}` : ""}`);
    // Общий модуль: `ОбщегоНазначенияКлиентСервер.Метод(…)` — тип-структура с
    // полями-функциями (имя модуля как алиас). Процедуры — `=> Неопределено`.
    if (obj.kind.toLowerCase() === "commonmodules") {
      const methods = obj.routines.map((r) => {
        const params = r.params.map(() => "Любой").join(", ");
        const ret = r.isFunction ? (r.returnType ? renderType(r.returnType) : "Любой") : "Неопределено";
        return `\t${safeFieldName(r.name)}: (${params}) => ${ret}`;
      });
      if (methods.length > 0) {
        out.push(`Тип ${obj.name} = Структура<{\n${methods.join(",\n")}\n}>;`);
      } else {
        out.push(`Тип ${obj.name} = Структура<{}>;`);
      }
      if (notes) {
        out.push(`// Методы общего модуля (${obj.routines.length})`);
      }
      out.push("");
      continue;
    }
    // 1. Структура-ссылка (реквизиты) и привязка платформенного имени.
    const refStructs = renderReferenceStructs(obj);
    if (refStructs) {
      out.push(refStructs.types);
      out.push(refStructs.maps);
    }
    const regDecls = renderRegisterTables(obj);
    if (regDecls) out.push(regDecls);
    const aliasBase = (aliasCount.get(obj.name.toLowerCase()) ?? 0) > 1 ? `${obj.name}${kindSuffix(obj.kind)}` : obj.name;
    if (managerAliases) {
      out.push(`Тип ${aliasBase}Менеджер = ${obj.name}.Менеджер;`);
      // Коллекция менеджеров: `Справочники.Склады` (без `.Менеджер`),
      // как платформа обращается к менеджеру объекта в коде.
      const collection = managerCollection(obj.kind);
      if (collection && (aliasCount.get(obj.name.toLowerCase()) ?? 0) <= 1) {
        out.push(`#1c ${collection}.${obj.name} = ${aliasBase}Менеджер;`);
      }
    }
    if (notes && obj.attributes.length > 0) {
      const sample = obj.attributes
        .slice(0, 6)
        .map((a) => `${a.name}: ${renderType(a.type)}`)
        .join(", ");
      const more = obj.attributes.length > 6 ? ", …" : "";
      out.push(`// Реквизиты (${obj.attributes.length}): ${sample}${more}`);
    }
    if (notes && obj.tabularSections.length > 0) {
      out.push(
        `// Табличные части: ${obj.tabularSections
          .map((ts) => `${ts.name} (${ts.attributes.length})`)
          .join(", ")}`,
      );
    }
    for (const r of obj.routines) out.push(renderRoutine(obj.name, r));
    for (const ps of obj.parameterStructs) out.push(renderParameterStruct(obj.name, ps));
    if (managerAliases || obj.routines.length > 0 || obj.parameterStructs.length > 0) out.push("");
  }
  // Ссылки `XСсылкаДанные` — после всех типов: псевдонимы разрешаются лениво.
  out.push(...mapsRefs);
  return out.join("\n");
}

/**
 * Декларации типов для ссылок/объектов объекта метаданных и привязки
 * платформенных имён (`#1c СправочникСсылка.X = …`).
 */
/** Имена объектов, для которых генерируются структуры (в нижнем регистре). */
let knownObjectNames = new Set<string>();
/** Привязки `#1c XСсылкаДанные = XСсылка` — после всех типов. */
let mapsRefs: string[] = [];

function renderReferenceStructs(obj: ObjectDecl): { types: string; maps: string } | null {
  const refParts = platformRefParts(obj.kind);
  if (!refParts) return null;
  // Перечисление: значения становятся членами «менеджера значений»,
  // чтобы `Перечисления.X.Значение` проверялось по списку из метаданных.
  if (obj.kind.toLowerCase() === "enums") {
    const values = obj.enumValues ?? [];
    if (values.length === 0) return null;
    const valueType = `${obj.name}Значение`;
    const holder = `${obj.name}Значения`;
    // Значение перечисления — структура, у которой непустое ровно одно поле
    // (имя значения). Все поля вариантов обязательны, чтобы `.Имя` всегда был.
    const fields = values.map((v) => `\t${safeFieldName(v)}: ${valueType}`);
    const enumFields = [
      "\tИмя: Строка",
      "\tНаименование: Строка",
      `\tПредставление: Строка`,
      ...values.map((v) => `\t${safeFieldName(v)}: ${valueType}`),
    ];
    const types =
      `Тип ${valueType} = Структура<{\n${enumFields.join(",\n")}\n}>;\n` +
      `Тип ${holder} = Структура<{\n${fields.join(",\n")}\n}>;`;
    // Ссылочные поля структур пишутся как `X.ЗначениеДанные` — даём привязку.
    const maps = `#1c Перечисления.${obj.name} = ${holder};\n#1c Перечисления.${obj.name}ЗначениеДанные = ${valueType};`;
    return { types, maps };
  }
  // Поля структуры разделяются запятыми (как в синтаксисе структуры).
  const fields = obj.attributes.map((a) => `\t${safeFieldName(a.name)}: ${renderRefType(a.type)}`);
  if (fields.length === 0) return null;
  // `XСсылка` — структура реквизитов; `XСсылкаДанные` ссылается на неё.
  // Псевдонимы `Тип A = B` разрешаются лениво: ссылки на объекты, объявленные
  // позже (внутри тех же реквизитов), не дают «Неизвестный тип».
  const baseName = `${obj.name}${refParts.suffix}`;
  const structName = `${baseName}Данные`;
  const struct = `Тип ${baseName} = Структура<{\n${fields.join(",\n")}\n}>;`;
  mapsRefs.push(`#1c ${refParts.prefix}.${obj.name}Данные = ${baseName};`);
  // Табличные части: отдельные структуры `X.<ТЧ>`, доступные в запросах как
  // `Справочник.X.<ТЧ>`.
  const tsTypes = obj.tabularSections.map((ts) => {
    const cols = ts.attributes.map((a) => `\t${safeFieldName(a.name)}: ${renderRefType(a.type)}`);
    if (cols.length === 0) return "";
    return `Тип ${obj.name}ТабличнаяЧасть_${ts.name} = Структура<{\n${cols.join(",\n")}\n}>;`;
  });
  const tsNonEmpty = tsTypes.filter((t) => t.length > 0);
  const withTs = tsNonEmpty.length > 0 ? struct + "\n" + tsNonEmpty.join("\n") : struct;
  // Привязки табличных частей: `Справочник.X.ТЧ = XТабличнаяЧасть_ТЧ`.
  const tsMaps = obj.tabularSections.map(
    (ts) => `#1c ${refParts!.prefix.replace("Ссылка", "")}.${obj.name}.${ts.name} = ${obj.name}ТабличнаяЧасть_${ts.name};`,
  );
  const maps = [
    `#1c ${refParts.prefix}.${obj.name} = ${baseName};`,
    `#1c ${refParts.objectPrefix}.${obj.name} = ${baseName};`,
    ...tsMaps,
  ].join("\n");
  return { types: withTs, maps };
}

/**
 * Декларации таблиц регистра: физическая (`РегистрНакопления.X`) и виртуальные
 * (`…X.Остатки`, `…X.Обороты`, `…X.СрезПоследних`) — для типизации запросов.
 */
function renderRegisterTables(obj: ObjectDecl): string | null {
  const info = obj.register;
  if (!info) return null;
  const prefix = info.kind === "AccumulationRegisters" ? "РегистрНакопления" : "РегистрСведений";
  const tables: { table: string; columns: AttributeDecl[] }[] = [
    { table: `${prefix}.${obj.name}`, columns: baseTableColumns(info) },
    ...virtualTables(info.kind, obj.name, info).map((t) => ({ table: t.table, columns: t.columns })),
  ];
  const lines: string[] = [];
  for (const t of tables) {
    const fields = t.columns.map((a) => `\t${safeFieldName(a.name)}: ${renderRefType(a.type)}`);
    if (fields.length === 0) continue;
    const alias = `${obj.name}Таблица_${t.table.split(".").slice(2).join("_")}`;
    lines.push(`Тип ${alias} = Структура<{\n${fields.join(",\n")}\n}>;`);
    lines.push(`#1c ${t.table} = ${alias};`);
  }
  return lines.length > 0 ? lines.join("\n") : null;
}

/** Коллекция менеджеров 1С для вида метаданных (`Справочники`, `Документы`, …). */
function managerCollection(kind: string): string | null {
  switch (kind.toLowerCase()) {
    case "catalogs":
      return "Справочники";
    case "documents":
      return "Документы";
    case "informationregisters":
      return "РегистрыСведений";
    case "accumulationregisters":
      return "РегистрыНакопления";
    default:
      return null;
  }
}

/**
 * Стандартные реквизиты объекта (есть всегда, настраиваются в XML):
 * `Наименование` (DescriptionLength > 0), `Код` (CodeLength > 0),
 * `Дата` (документы) и `Номер` (документы и планы обмена).
 */
function standardAttributesOf(kind: string, root: string): AttributeDecl[] {
  const k = kind.toLowerCase();
  if (!["catalogs", "documents", "exchangeplans", "chartofcharacteristictypes"].includes(k)) return [];
  const out: AttributeDecl[] = [];
  const len = (name: string): number => Number(simpleProperty(root, name) ?? "0") || 0;
  if (k === "documents") {
    out.push({ name: "Дата", type: { kind: "primitive", type: "Дата" }, tabularParts: [] });
  }
  if (len("CodeLength") > 0 && k !== "documents") {
    out.push({ name: "Код", type: { kind: "primitive", type: "Строка" }, tabularParts: [] });
  }
  if (len("DescriptionLength") > 0) {
    out.push({ name: "Наименование", type: { kind: "primitive", type: "Строка" }, tabularParts: [] });
  }
  if (k === "documents" || k === "exchangeplans") {
    out.push({ name: "Номер", type: { kind: "primitive", type: "Строка" }, tabularParts: [] });
  }
  return out;
}

/** Суффикс вида метаданных для уникализации одноимённых объектов. */
function kindSuffix(kind: string): string {
  switch (kind.toLowerCase()) {
    case "catalogs":
      return "Справочник";
    case "documents":
      return "Документ";
    case "exchangeplans":
      return "ПланОбмена";
    case "chartofcharacteristictypes":
      return "ПланВидовХарактеристик";
    case "enums":
      return "Перечисление";
    default:
      return kind;
  }
}

/** Префиксы платформенных типов для вида метаданных. */
function platformRefParts(kind: string): { prefix: string; objectPrefix: string; suffix: string } | null {
  switch (kind.toLowerCase()) {
    case "catalogs":
      return { prefix: "СправочникСсылка", objectPrefix: "СправочникОбъект", suffix: "Ссылка" };
    case "documents":
      return { prefix: "ДокументСсылка", objectPrefix: "ДокументОбъект", suffix: "Ссылка" };
    case "exchangeplans":
      return { prefix: "ПланОбменаСсылка", objectPrefix: "ПланОбменаОбъект", suffix: "Ссылка" };
    case "chartofcharacteristictypes":
      return { prefix: "ПланВидовХарактеристикСсылка", objectPrefix: "ПланВидовХарактеристикОбъект", suffix: "Ссылка" };
    case "enums":
      return { prefix: "ПеречислениеСсылка", objectPrefix: "Перечисление", suffix: "Значение" };
    default:
      return null;
  }
}

/**
 * Тип реквизита в объявлении. Ссылки на другие объекты записываются именем их
 * сгенерированного типа (`НоменклатураСсылка`), чтобы поля проверялись.
 */
function renderRefType(spec: TypeSpec): string {
  if (spec.kind === "ref") {
    const m = spec.ref.match(/^([A-Za-zА-Яа-яЁё]+)\.(.+)$/);
    if (m) {
      const kind = m[1]!.toLowerCase();
      const name = m[2]!;
      // Если тип объекта не объявлен в этом наборе — оставляем платформенное имя.
      if (!knownObjectNames.has(name.toLowerCase())) return spec.ref;
      if (kind === "catalog" || kind === "document" || kind === "exchangeplan" || kind === "chartofcharacteristictypes") {
        return `${name}СсылкаДанные`;
      }
      if (kind === "enum") return `${name}ЗначениеДанные`;
    }
    return spec.ref;
  }
  if (spec.kind === "union") return spec.members.map(renderRefType).join(" | ");
  return renderType(spec);
}

/** Имена полей структуры: пробелы и знаки недопустимы — заменяем подчёркиванием. */
function safeFieldName(name: string): string {
  return /^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/.test(name) ? name : name.replace(/[^A-Za-zА-Яа-яЁё0-9_]/g, "_");
}

function renderRoutine(owner: string, r: RoutineDecl): string {
  const kw = r.isFunction ? "Функция" : "Процедура";
  const params = r.params.map(renderParam).join(", ");
  const ret = r.isFunction && r.returnType ? `: ${renderType(r.returnType)}` : "";
  // Возврат из конфигурации (`<ReturnType>` в XML): `XСсылка` — точный тип.
  const inferred = r.isFunction && !r.returnType ? inferReturnFromName(owner, r.name) : null;
  const retFinal = ret || (inferred ? `: ${inferred}` : "");
  const end = r.isFunction ? "КонецФункции" : "КонецПроцедуры";
  // Имя получает префикс объекта: у менеджеров разных объектов методы с
  // одинаковыми именами (`РеквизитыРедактируемыеВГрупповойОбработке`) иначе
  // конфликтуют в одном модуле.
  return `${kw} ${owner}_${r.name}(${params})${retFinal} Экспорт\n${end}`;
}

/**
 * Возврат по имени экспортной функции модуля менеджера, если в XML его нет:
 * `ЭтоГруппа` → `Булево`, `ПоУмолчанию`/`ПоКоду` → ссылка на объект,
 * `Заполнить`/`ПриЗаписи` — процедуры (уже не функции). Неизвестное —
 * `null` (останется «Любой»).
 */
function inferReturnFromName(owner: string, name: string): string | null {
  const n = name.toLowerCase();
  const ref = `${owner}Ссылка`;
  if (/(этогруппа|этоэлемент|контроль|отключен|разрешен|проверка|включает)/u.test(n)) return "Булево";
  if (/(поумолчанию|покоду|понаименованию|ссылку|существующ)/u.test(n)) return ref;
  return null;
}

function renderParam(p: ParamDecl): string {
  const base = p.type ? `${p.name}: ${renderType(p.type)}` : p.name;
  const v = p.byValue ? `Знач ${base}` : base;
  return p.defaultValue ? `${v} = ${p.defaultValue}` : v;
}

export function renderType(spec: TypeSpec): string {
  switch (spec.kind) {
    case "primitive":
      return spec.type;
    case "ref":
      return spec.ref;
    case "dynamic":
      return "Любой";
    case "union":
      return spec.members.map(renderType).join(" | ");
  }
}

function renderParameterStruct(owner: string, ps: ParameterStructDecl): string {
  const fields = ps.fields
    .map((f) => `  ${f.name}${f.optional ? "?" : ""}: ${f.type ? renderType(f.type) : "Любой"}`)
    .join(",\n");
  const alias = ps.name.replace(/^Параметры?/i, "");
  return `Тип Параметры${owner}${alias} = Структура<{\n${fields}\n}>;`;
}

/** Lightweight directory summary for the CLI. */
export function describeObjects(objects: ObjectDecl[]): string {
  const byKind = new Map<string, number>();
  let routines = 0;
  let structs = 0;
  for (const o of objects) {
    byKind.set(o.kind, (byKind.get(o.kind) ?? 0) + 1);
    routines += o.routines.length;
    structs += o.parameterStructs.length;
  }
  const parts = [...byKind].map(([k, n]) => `${k}: ${n}`);
  return `${parts.join(", ")} | экспортных методов: ${routines} | структур параметров: ${structs}`;
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
