// Модель метаданных для типизации запросов: строит `tableColumns()` по
// сгенерированным декларациям `.tsl` (`Тип XСсылка = Структура<{…}>` +
// `#1c СправочникСсылка.X = XСсылка;`).
//
// Дополнительно подставляет «стандартные поля» объектов (Ссылка, Дата, Номер,
// Проведен, ПометкаУдаления, Это и т.п.), которых нет в XML-списке реквизитов.

import { readFileSync } from "node:fs";
import { parse } from "../parser/parser.js";
import type * as A from "../ast/nodes.js";
import type { ColumnType, MetadataModel } from "./query.js";

type Primitive = "Строка" | "Число" | "Булево" | "Дата" | "Неопределено" | "Null";

interface TableInfo {
  columns: Map<string, ColumnType>;
}

/** Платформенные префиксы для вида метаданных. */
const KIND_PREFIXES: [string, string][] = [
  ["СправочникСсылка.", "Справочник."],
  ["СправочникОбъект.", "Справочник."],
  ["ДокументСсылка.", "Документ."],
  ["ДокументОбъект.", "Документ."],
  ["ПланОбменаСсылка.", "ПланОбмена."],
  ["ПланОбменаОбъект.", "ПланОбмена."],
  ["ПланВидовХарактеристикСсылка.", "ПланВидовХарактеристик."],
  ["ПланВидовХарактеристикОбъект.", "ПланВидовХарактеристик."],
];

/** Разделы регистров и прочих объектов, у которых есть «Ссылка». */
const REF_LIKE_PREFIXES = [
  "Справочник.",
  "Документ.",
  "ПланОбмена.",
  "ПланВидовХарактеристик.",
  "Перечисление.",
];

export interface BuildModelOptions {
  /** Файл(ы) деклараций, сгенерированных `tsl decls`. */
  decls: string[];
}

export function buildMetadataModel(files: string[]): MetadataModel {
  const byName = new Map<string, TableInfo>();
  /** Табличные части: `Справочник.X.ТЧ` → колонки. */
  const tabularSections = new Map<string, TableInfo>();
  const platformAlias = new Map<string, string>(); // платф. имя → имя типа декларации

  for (const file of files) {
    const src = readFileSync(file, "utf8");
    const { file: ast } = parse(file, src);
    const typeAliases = new Map<string, A.TypeExpr>();
    for (const item of ast.items) {
      if (item.kind === "TypeAliasDecl") typeAliases.set(item.name.toLowerCase(), item.type);
      if (item.kind === "PlatformTypeMap") {
        platformAlias.set(item.platformName.toLowerCase(), item.aliasName);
      }
    }
    for (const [aliasName, typeExpr] of typeAliases) {
      const columns = resolveStructColumns(typeExpr, typeAliases, 0);
      if (columns) byName.set(aliasName, { columns });
    }
    // Имена реквизитов — как в исходных декларациях (для единообразия вывода),
    // но поиск — без регистра.
  }

  // Таблицы по платформенным именам: `Справочник.Номенклатура` → колонки.
  const tables = new Map<string, TableInfo>();
  for (const [platformNameLower, aliasName] of platformAlias) {
    const info = byName.get(aliasName.toLowerCase());
    if (!info) continue;
    const tableName = platformNameToTable(platformNameLower);
    if (!tableName) continue;
    tables.set(tableName.toLowerCase(), info);
  }

  // Табличные части: привязка `#1c Справочник.X.ТЧ = XТабличнаяЧасть_ТЧ`.
  for (const [platformNameLower, aliasName] of platformAlias) {
    if (!/^(справочник|документ|планобмена|планвидовхарактеристик)\./i.test(platformNameLower)) continue;
    const info = byName.get(aliasName.toLowerCase());
    if (!info) continue;
    tabularSections.set(platformNameLower.replace(/^справочникобъект\./, "справочник."), info);
    tabularSections.set(platformNameLower, info);
  }

  return {
    tableColumns(table: string): Map<string, ColumnType> | null {
      const normalized = table.toLowerCase();
      const direct = tables.get(normalized);
      if (direct) return withStandardFields(direct.columns, table);
      // `Справочник.X.ТЧ` — табличная часть объекта X.
      const parts = table.split(".");
      if (parts.length >= 3) {
        const prefix = `${parts[0]}.${parts[1]}`;
        const tsName = parts.slice(2).join(".");
        const owner = tables.get(prefix.toLowerCase());
        const ts = tabularSections.get(`${prefix}.${tsName}`.toLowerCase());
        if (owner && ts) return withStdTsFields(ts.columns, prefix);
        return null;
      }
      return null;
    },

    refColumns(ref: string): Map<string, ColumnType> | null {
      // `Любой`/`Строка` и прочие скаляры — разыменования нет.
      if (!ref.includes(".")) return null;
      // `СправочникСсылка.X` / `ДокументСсылка.X` → таблица `Справочник.X`.
      const table = platformNameToTable(ref.toLowerCase());
      if (!table) return null;
      const normalized = table.toLowerCase();
      const info = byName.get(normalized) ?? tables.get(normalized);
      if (!info) return null;
      return withStandardFields(info.columns, table);
    },
  };
}

/** `СправочникСсылка.Номенклатура` → `Справочник.Номенклатура`. */
function platformNameToTable(platformNameLower: string): string | null {
  for (const [platformPrefix, tablePrefix] of KIND_PREFIXES) {
    const p = platformPrefix.toLowerCase();
    if (platformNameLower.startsWith(p)) {
      return tablePrefix + platformNameLower.slice(p.length).replace(/^\./, "");
    }
  }
  return null;
}

function resolveStructColumns(
  te: A.TypeExpr,
  aliases: Map<string, A.TypeExpr>,
  depth: number,
): Map<string, ColumnType> | null {
  if (depth > 20) return null;
  if (te.kind === "StructType") {
    const cols = new Map<string, ColumnType>();
    for (const f of te.fields) {
      cols.set(f.name.toLowerCase(), toColumnType(f.type, aliases, depth + 1));
    }
    return cols;
  }
  if (te.kind === "NamedType" && te.parts.length === 1) {
    const target = aliases.get(te.parts[0]!.toLowerCase());
    if (target) return resolveStructColumns(target, aliases, depth + 1);
  }
  return null;
}

function toColumnType(te: A.TypeExpr, aliases: Map<string, A.TypeExpr>, depth: number): ColumnType {
  if (depth > 20) return { kind: "dynamic" };
  switch (te.kind) {
    case "UnionType": {
      const members = te.members.map((m) => toColumnType(m, aliases, depth + 1));
      return { kind: "union", members };
    }
    case "NamedType": {
      const head = te.parts[0]!.toLowerCase();
      const primitive = primitiveOf(head);
      if (primitive) return { kind: "primitive", name: primitive };
      if (te.parts.length === 1) {
        // `XСсылкаДанные` — псевдоним структуры реквизитов; в запросе это ссылка
        // на объект X. Аналогично `XЗначениеДанные` → значение перечисления.
        const refName = dataAliasToRefType(head);
        if (refName) return refName;
        const target = aliases.get(head);
        if (target) return toColumnType(target, aliases, depth + 1);
      }
      // Платформенная ссылка (`Catalog.X` и т.п.) — квалифицированное имя.
      return { kind: "ref", ref: te.parts.join(".") };
    }
    default:
      return { kind: "dynamic" };
  }
}

/** `валютыссылкаданные` → `{ kind: "ref", ref: "СправочникСсылка.Валюты" }`. */
function dataAliasToRefType(nameLower: string): ColumnType | null {
  const m = /^(.+?)(ссылка|значение)данные$/.exec(nameLower);
  if (!m) return null;
  const baseName = m[1]!;
  const isEnum = m[2] === "значение";
  const ref = `${isEnum ? "ПеречислениеСсылка" : "СправочникСсылка"}.${baseName}`;
  return { kind: "ref", ref };
}

function primitiveOf(nameLower: string): Primitive | null {
  switch (nameLower) {
    case "строка":
      return "Строка";
    case "число":
      return "Число";
    case "булево":
      return "Булево";
    case "дата":
      return "Дата";
    case "неопределено":
      return "Неопределено";
    case "null":
      return "Null";
    default:
      return null;
  }
}

/**
 * Стандартные поля, которых нет в списке реквизитов: их определяет сам объект.
 * Добавляются в таблицу для запросов (`Ссылка`, `Дата`, `Номер`, …).
 */
function withStandardFields(columns: Map<string, ColumnType>, table: string): Map<string, ColumnType> {
  const normalized = table.toLowerCase();
  const out = new Map(columns);
  const refType: ColumnType = { kind: "ref", ref: table };

  if (normalized.startsWith("справочник.") || normalized.startsWith("планвидовхарактеристик.")) {
    setIfAbsent(out, "ссылка", refType);
    setIfAbsent(out, "пометкаудаления", bool());
    setIfAbsent(out, "этотобъект", refType);
    setIfAbsent(out, "наименование", str());
    setIfAbsent(out, "код", str());
    setIfAbsent(out, "родитель", refType);
    setIfAbsent(out, "владелец", { kind: "dynamic" });
    setIfAbsent(out, "этогруппа", bool());
    return out;
  }
  if (normalized.startsWith("документ.")) {
    setIfAbsent(out, "ссылка", refType);
    setIfAbsent(out, "пометкаудаления", bool());
    setIfAbsent(out, "этотобъект", refType);
    setIfAbsent(out, "дата", { kind: "primitive", name: "Дата" });
    setIfAbsent(out, "номер", str());
    setIfAbsent(out, "проведен", bool());
    return out;
  }
  if (normalized.startsWith("планобмена.")) {
    setIfAbsent(out, "ссылка", refType);
    setIfAbsent(out, "пометкаудаления", bool());
    setIfAbsent(out, "этотобъект", refType);
    setIfAbsent(out, "код", str());
    setIfAbsent(out, "наименование", str());
    return out;
  }
  return out;
}

/** Стандартные поля ТЧ: `Ссылка` — ссылка на объект-владелец. */
function withStdTsFields(cols: Map<string, ColumnType>, ownerTable: string): Map<string, ColumnType> {
  const out = new Map(cols);
  const type: ColumnType =
    ownerTable.split(".")[0]?.toLowerCase() === "документ"
      ? { kind: "ref", ref: `ДокументСсылка.${ownerTable.split(".")[1] ?? ""}` }
      : { kind: "ref", ref: `СправочникСсылка.${ownerTable.split(".")[1] ?? ""}` };
  setIfAbsent(out, "ссылка", type);
  return out;
}

function setIfAbsent(m: Map<string, ColumnType>, key: string, value: ColumnType): void {
  if (!m.has(key)) m.set(key, value);
}
function str(): ColumnType {
  return { kind: "primitive", name: "Строка" };
}
function bool(): ColumnType {
  return { kind: "primitive", name: "Булево" };
}
