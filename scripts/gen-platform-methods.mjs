// Генератор методов платформы 1С из синтакс-помощника (shcntx_ru.hbk).
//
// Источник: HTML-страницы синтакс-помощника в контейнере платформы
// (/opt/1cv8/x86_64/<версия>/shcntx_ru.hbk — ZIP с объектными страницами
// `objects/catalog234/<Type>.html` и `<obj>/methods/<Method><n>.html`).
// Берём русские имена методов и сигнатуры (параметры, возврат).
//
//   node scripts/gen-platform-methods.mjs [путь-к-shcntx_ru.hbk] > src/checker/platform-methods-data.ts
//
// Сгенерированный файл НЕ коммитится (в .gitignore): `npm run build` (prebuild)
// перегенерирует его из установленной платформы; `npm run platform:methods` — явно.

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";

/** Версия из пути: `8.3.27.1936` → [8, 3, 27, 1936] (для выбора самой новой платформы). */
function versionOf(p) {
  const m = /(\d+)\.(\d+)\.(\d+)\.(\d+)/.exec(p) ?? /(\d+)\.(\d+)\.(\d+)/.exec(p);
  return m ? m.slice(1).map(Number) : [];
}
function cmpVersion(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Все найденные `shcntx_ru.hbk` (Linux `/opt/1cv8/…`, Windows `Program Files\1cv8\…`). */
function findAllHbk() {
  const roots = [
    "/opt/1cv8/x86_64", // Linux
    "/opt/1cv8", // Linux (другая раскладка)
    process.env["ProgramFiles"] ? join(process.env["ProgramFiles"], "1cv8") : "",
    process.env["ProgramFiles(x86)"] ? join(process.env["ProgramFiles(x86)"], "1cv8") : "",
    "C:\\Program Files\\1cv8",
    "C:\\Program Files (x86)\\1cv8",
    join(homedir(), "1cv8"),
  ].filter(Boolean);
  const found = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    // В Linux: `/opt/1cv8/x86_64/<ver>/shcntx_ru.hbk`,
    // в Windows: `Program Files\1cv8\<ver>\bin\shcntx_ru.hbk` или `…\<ver>\shcntx_ru.hbk`.
    const stack = [root];
    const seen = new Set();
    while (stack.length > 0) {
      const dir = stack.pop();
      if (seen.has(dir)) continue;
      seen.add(dir);
      const direct = join(dir, "shcntx_ru.hbk");
      if (existsSync(direct)) {
        found.push(direct);
        continue;
      }
      let entries = [];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        if (/^\d+\.\d+/.test(e.name) || e.name === "bin" || e.name === "x86_64") stack.push(join(dir, e.name));
      }
    }
  }
  return found;
}

/** Самая новая установленная платформа (по номеру версии в пути). */
function findHbk() {
  const all = findAllHbk();
  if (all.length === 0) return null;
  all.sort((a, b) => cmpVersion(versionOf(b), versionOf(a)) || b.localeCompare(a));
  return all[0];
}

const here = dirname(fileURLToPath(import.meta.url));
const defaultOut = resolve(here, "..", "src", "checker", "platform-methods-data.ts");

const args = process.argv.slice(2);
const auto = args.includes("--auto");
const positional = args.filter((a) => !a.startsWith("--"));
const outPath = resolve(positional[1] ?? defaultOut);
const explicit = (positional[0] ?? "").trim() || (process.env.TYPED1C_HBK || "").trim();

const autoMsg =
  "Тип данных платформы не сгенерирован (нет shcntx_ru.hbk — синтакс-помощника 1С).\n" +
  "  Установите платформу 1С:Предприятие или укажите путь: TYPED1C_HBK=/путь/к/shcntx_ru.hbk\n" +
  "  затем выполните: npm run platform:methods (или npm run build).";

// Путь к `shcntx_ru.hbk`: явно (аргумент / `TYPED1C_HBK`) или автопоиск.
// Если явный путь не существует — считаем, что платформы нет (то же сообщение).
let hbk = explicit || findHbk();
if (hbk && !existsSync(hbk)) hbk = null;

/** `--auto`: не перегенерировать, если файл актуальнее исходника. */
if (auto) {
  if (!hbk) {
    if (existsSync(outPath)) {
      // Файл уже есть (сгенерирован ранее) — переиспользуем.
      process.exit(0);
    }
    console.error(autoMsg);
    process.exit(1);
  }
  if (existsSync(outPath)) {
    const outTime = statSync(outPath).mtimeMs;
    const srcTime = statSync(hbk).mtimeMs;
    if (outTime >= srcTime) process.exit(0);
  }
}

if (!hbk) {
  console.error(autoMsg);
  process.exit(1);
}
const data = readFileSync(hbk);

/** Разбор локальных заголовков ZIP (PK\x03\x04): имя → { data }. */
function readZip(buf) {
  const files = new Map();
  let pos = 0;
  while (true) {
    const i = buf.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), pos);
    if (i < 0) break;
    const method = buf.readUInt16LE(i + 8);
    const crc = buf.readUInt32LE(i + 14);
    const csize = buf.readUInt32LE(i + 18);
    const namelen = buf.readUInt16LE(i + 26);
    const extralen = buf.readUInt16LE(i + 28);
    const name = buf.subarray(i + 30, i + 30 + namelen).toString("utf8");
    const off = i + 30 + namelen + extralen;
    if (csize > 0 && off + csize <= buf.length) {
      let raw = buf.subarray(off, off + csize);
      if (csize === 0xffffffff || (method === 0 && crc !== 0)) {
        // data descriptor / нестандартный размер — не трогаем
      } else {
        let content;
        if (method === 8) {
          try {
            content = inflateRawSync(raw);
          } catch {
            content = null;
          }
        } else if (method === 0) {
          content = raw;
        }
        if (content) files.set(name, content);
      }
    }
    pos = i + 4;
  }
  return files;
}

function stripHtml(s) {
  return s
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .trim();
}

/** "Структура (Structure)" → { ru, en } */
function parseTitle(title) {
  const m = /^(.*?)\s*\(([^)]*)\)\s*$/.exec(title.trim());
  return m ? { ru: m[1].trim(), en: m[2].trim() } : { ru: title.trim(), en: title.trim() };
}

/** Объектная страница: русское/английское имя + список методов (рус/англ). */
function parseObjectPage(html) {
  const h1 = /<h1[^>]*>(.*?)<\/h1>/.exec(html);
  if (!h1) return null;
  const { ru, en } = parseTitle(stripHtml(h1[1]));
  const linksOf = (chapter) => {
    const out = [];
    const mi = html.indexOf(chapter);
    if (mi < 0) return out;
    let seg = html.slice(mi);
    const next = seg.indexOf('<p class="V8SH_chapter"', 10);
    if (next > 0) seg = seg.slice(0, next);
    for (const m of seg.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)) {
      const t = parseTitle(stripHtml(m[2]));
      out.push({ ru: t.ru, en: t.en, href: m[1] });
    }
    return out;
  };
  const methods = linksOf("Методы:");
  const props = linksOf("Свойства:");
  return { ru, en, methods, props };
}

/** Страница свойства: тип из «Тип: <Имя>» (первая строка описания). */
function parsePropertyPage(html) {
  const i = html.indexOf("Тип:");
  if (i < 0) return "";
  const rest = html.slice(i + "Тип:".length);
  const end = rest.search(/<br|<p class="V8SH_chapter"/);
  const seg = stripHtml(end > 0 ? rest.slice(0, end) : rest.slice(0, 300));
  const m = /^\s*([^.<]+)/.exec(seg);
  return m ? m[1].trim() : "";
}

/** Страница метода: сигнатура `Метод(<A>, <B>)`, возврат `Тип: ...`, описание. */
function parseMethodPage(html) {
  let syntax = "";
  const si = html.indexOf("Синтаксис:</p>");
  if (si >= 0) {
    const rest = html.slice(si + "Синтаксис:</p>".length);
    const next = rest.indexOf('<p class="V8SH_chapter"');
    syntax = stripHtml(next > 0 ? rest.slice(0, next) : rest);
    // «Вставить(<Ключ>, <Значение>)» → params: ["<Ключ>", "<Значение>"]
  }
  let ret = "";
  const ri = html.indexOf("Возвращаемое значение:");
  if (ri >= 0) {
    const rest = html.slice(ri);
    const next = rest.indexOf('<p class="V8SH_chapter"', 10);
    const seg = stripHtml(next > 0 ? rest.slice(0, next) : rest);
    const m = /Тип:\s*([^.\n]+)/.exec(seg);
    if (m) ret = m[1].trim();
  }
  // Параметры: все `<div class="V8SH_rubric">` с "&lt;Имя&gt; (обязательный|необязательный)"
  const params = [];
  const pi = html.indexOf("Параметры:</p>");
  if (pi >= 0) {
    const rest = html.slice(pi);
    const end = rest.indexOf('<p class="V8SH_chapter"', 10);
    const seg = end > 0 ? rest.slice(0, end) : rest;
    // режем по div V8SH_rubric
    const chunks = seg.split('<div class="V8SH_rubric">').slice(1);
    for (const c of chunks) {
      const name = /<p[^>]*>(.*?)<\/div>/.exec(c);
      if (!name) continue;
      const head = stripHtml(name[1]);
      const optional = /необязательный/i.test(head);
      const nm = head.replace(/\s*\((обязательный|необязательный)\)\s*$/, "").replace(/[<>]/g, "").trim();
      // Тип: сразу после заголовка — «Тип: <a …>Строка</a>.» либо «Тип: Произвольный.»
      const typeM = /Тип:\s*([^.<]+)/.exec(stripHtml(c));
      const type = typeM ? typeM[1].trim() : "";
      params.push({ name: nm, type, optional });
    }
  }
  return { syntax, ret, params };
}

const files = readZip(data);
const objectPages = [];
for (const [name] of files) {
  if (!name.startsWith("objects/")) continue;
  if (/\/methods\/|\/properties\/|\/ctors\/|\/fields\/|\/params\/|\/events\//.test(name)) continue;
  if (!name.endsWith(".html")) continue;
  objectPages.push(name);
}

// Отбираем категории: универсальные коллекции (catalog234), запросы (catalog213),
// Файл (catalog63/catalog343), ОписаниеТипов (catalog63/catalog316).
const WANTED_PREFIXES = [
  "objects/catalog234/",
  "objects/catalog213/",
  "objects/catalog63/catalog343/",
  "objects/catalog63/catalog316/",
];

const out = {};
for (const p of objectPages) {
  if (!WANTED_PREFIXES.some((w) => p.startsWith(w))) continue;
  const html = files.get(p)?.toString("utf8");
  if (!html) continue;
  const obj = parseObjectPage(html);
  if (!obj || !obj.methods.length) continue;
  const methods = {};
  for (const m of obj.methods) {
    // href относительный: "Structure/methods/Insert728.html"
    const base = p.slice(0, p.lastIndexOf("/"));
    const href = m.href.startsWith("v8help://") ? m.href.replace("v8help://SyntaxHelperContext/", "") : `${base}/${m.href}`;
    const content = files.get(href) ?? files.get(href.replace(/\.html$/, ".html"));
    let sig = { params: [], ret: "" };
    if (content) sig = parseMethodPage(content.toString("utf8"));
    methods[m.ru] = {
      en: m.en,
      ret: sig.ret,
      params: sig.params.map((x) => ({ name: x.name, type: x.type, optional: x.optional })),
    };
  }
  out[obj.ru] = {
    en: obj.en,
    methods,
  };
}

// Стандартные методы видов объектов платформы (`ДокументСсылка.<Имя>`,
// `ДокументОбъект.<Имя>`, `СправочникСсылка.<Имя>`, `СправочникОбъект.<Имя>`,
// `РегистрСведенийЗапись.<Имя>`, …): страницы `objects/catalog125/**` с
// заголовком «<Вид>.<&lt;Имя …&gt;>». Для конфигураций объекты X разные, а
// набор стандартных методов у вида один — храним по виду (`ДокументСсылка`).
const familyMethods = {};
for (const p of objectPages) {
  if (!p.startsWith("objects/catalog125/")) continue;
  const html = files.get(p)?.toString("utf8");
  if (!html) continue;
  const h1 = /<h1[^>]*>(.*?)<\/h1>/.exec(html);
  if (!h1) continue;
  const title = stripHtml(h1[1]);
  const m = /^(.+?)\.<Имя[^>]*>\s*\(([^()]*(?:\([^()]*\))?[^()]*)\)$/.exec(title);
  if (!m) continue;
  const ru = m[1].trim();
  const en = m[2].trim().replace(/\.<[^>]*>/, "");
  const obj = parseObjectPage(html);
  if (!obj || (!obj.methods.length && !obj.props.length)) continue;
  const methods = {};
  for (const mm of obj.methods) {
    const base = p.slice(0, p.lastIndexOf("/"));
    const href = mm.href.startsWith("v8help://")
      ? mm.href.replace("v8help://SyntaxHelperContext/", "")
      : `${base}/${mm.href}`;
    const content = files.get(href);
    let sig = { params: [], ret: "" };
    if (content) sig = parseMethodPage(content.toString("utf8"));
    methods[mm.ru] = {
      en: mm.en,
      ret: sig.ret,
      params: sig.params.map((x) => ({ name: x.name, type: x.type, optional: x.optional })),
    };
  }
  const props = {};
  for (const pp of obj.props) {
    const base = p.slice(0, p.lastIndexOf("/"));
    const href = pp.href.startsWith("v8help://")
      ? pp.href.replace("v8help://SyntaxHelperContext/", "")
      : `${base}/${pp.href}`;
    const content = files.get(href);
    const ret = content ? parsePropertyPage(content.toString("utf8")) : "";
    props[pp.ru] = { en: pp.en, ret };
  }
  familyMethods[ru] = { en, methods, props };
}

// Одиночные (не семейные) типы `catalog125` — `ПараметрыОбменаДанными`
// (`DataExchangeParameters`) и др.: тоже с методами/свойствами.
for (const p of objectPages) {
  if (!p.startsWith("objects/catalog125/")) continue;
  const html = files.get(p)?.toString("utf8");
  if (!html) continue;
  const h1 = /<h1[^>]*>(.*?)<\/h1>/.exec(html);
  if (!h1) continue;
  const title = stripHtml(h1[1]);
  if (/\.<Имя/.test(title)) continue;
  const obj = parseObjectPage(html);
  if (!obj || (!obj.methods.length && !obj.props.length)) continue;
  if (familyMethods[obj.ru]) continue;
  const methods = {};
  for (const mm of obj.methods) {
    const base = p.slice(0, p.lastIndexOf("/"));
    const href = mm.href.startsWith("v8help://")
      ? mm.href.replace("v8help://SyntaxHelperContext/", "")
      : `${base}/${mm.href}`;
    const content = files.get(href);
    let sig = { params: [], ret: "" };
    if (content) sig = parseMethodPage(content.toString("utf8"));
    methods[mm.ru] = {
      en: mm.en,
      ret: sig.ret,
      params: sig.params.map((x) => ({ name: x.name, type: x.type, optional: x.optional })),
    };
  }
  const props = {};
  for (const pp of obj.props) {
    const base = p.slice(0, p.lastIndexOf("/"));
    const href = pp.href.startsWith("v8help://")
      ? pp.href.replace("v8help://SyntaxHelperContext/", "")
      : `${base}/${pp.href}`;
    const content = files.get(href);
    const ret = content ? parsePropertyPage(content.toString("utf8")) : "";
    props[pp.ru] = { en: pp.en, ret };
  }
  familyMethods[obj.ru] = { en: obj.en, methods, props };
}

// Встроенные перечисления платформы (`ВидГраницы`, `РежимЗаписиДокумента`,
// `РежимПроведенияДокумента`, …): объектные страницы, где под заголовком
// `<p class="V8SH_chapter">Значения</p>` перечислены `<a>Имя (English)</a>`.
// Отбираем все такие объектные страницы (не методы/свойства).
const enums = {};
/** «Включая (Including)» → «Включая» */
function enumValueRu(text) {
  const m = /^(.*?)\s*\([^()]*\)\s*$/.exec(text.trim());
  return (m ? m[1] : text).trim();
}
for (const p of objectPages) {
  const html = files.get(p)?.toString("utf8");
  if (!html) continue;
  const h1 = /<h1[^>]*>(.*?)<\/h1>/.exec(html);
  if (!h1) continue;
  const title = stripHtml(h1[1]);
  const { ru, en } = parseTitle(title);
  if (!ru || enums[ru]) continue;
  const si = html.indexOf('<p class="V8SH_chapter">Значения</p>');
  if (si < 0) continue;
  let seg = html.slice(si + '<p class="V8SH_chapter">Значения</p>'.length);
  const next = seg.indexOf('<p class="V8SH_chapter"');
  if (next >= 0) seg = seg.slice(0, next);
  const values = [];
  for (const m of seg.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)) {
    const v = enumValueRu(stripHtml(m[2]));
    if (v && !values.includes(v)) values.push(v);
  }
  if (values.length === 0) continue;
  enums[ru] = { en, values };
}

// Глобальные процедуры и функции платформы: каталог «Глобальный контекст»
// (`objects/Global context/methods/**/<Method>.html`). Имя — из `<h1>`
// «Глобальный контекст.ТекущаяДата (Global context.CurrentDate)».
const globalMethods = {};
for (const [p, content] of files) {
  if (!p.startsWith("objects/Global context/methods/")) continue;
  if (!p.endsWith(".html")) continue;
  const html = content.toString("utf8");
  const h1 = /<h1[^>]*>(.*?)<\/h1>/.exec(html);
  if (!h1) continue;
  const title = stripHtml(h1[1]);
  const m = /^Глобальный контекст\.(.+?)\s*\((.*)\)$/.exec(title);
  if (!m) continue;
  const ru = m[1].trim();
  const en = m[2].trim().replace(/^Global context\./, "");
  if (!ru || globalMethods[ru]) continue;
  const sig = parseMethodPage(html);
  globalMethods[ru] = {
    en,
    ret: sig.ret,
    params: sig.params.map((x) => ({ name: x.name, type: x.type, optional: x.optional })),
  };
}

// Вывод TS-файла
const lines = [];
lines.push("// СГЕНЕРИРОВАНО scripts/gen-platform-methods.mjs из shcntx_ru.hbk (синтакс-помощник 1С).");
lines.push("// Не редактировать вручную — перегенерировать при обновлении платформы.");
lines.push("");
lines.push("export interface PlatformParamInfo {");
lines.push("  name: string;");
lines.push("  type: string;");
lines.push("  optional: boolean;");
lines.push("}");
lines.push("");
lines.push("export interface PlatformMethodInfo {");
lines.push("  en: string;");
lines.push("  ret: string;");
lines.push("  params: PlatformParamInfo[];");
lines.push("}");
lines.push("");
lines.push("export interface PlatformObjectInfo {");
lines.push("  en: string;");
lines.push("  methods: Record<string, PlatformMethodInfo>;");
lines.push("  /** Свойства вида/объекта (`Загрузка`, `Дата`, `ОбменДанными`, …). */");
lines.push("  props?: Record<string, { en: string; ret: string }>;");
lines.push("}");
lines.push("");
lines.push("export const PLATFORM_METHODS: Record<string, PlatformObjectInfo> = {");
for (const ru of Object.keys(out).sort((a, b) => a.localeCompare(b, "ru"))) {
  const o = out[ru];
  lines.push(`  ${JSON.stringify(ru)}: {`);
  lines.push(`    en: ${JSON.stringify(o.en)},`);
  lines.push(`    methods: {`);
  for (const [mru, m] of Object.entries(o.methods)) {
    lines.push(
      `      ${JSON.stringify(mru)}: { en: ${JSON.stringify(m.en)}, ret: ${JSON.stringify(m.ret)}, params: ${JSON.stringify(m.params)} },`,
    );
  }
  lines.push("    },");
  lines.push("  },");
}
lines.push("};");
lines.push("");
lines.push("/** Стандартные методы видов объектов платформы (`ДокументСсылка`, `ДокументОбъект`, `СправочникСсылка`, …). */");
lines.push("export const PLATFORM_TYPE_METHODS: Record<string, PlatformObjectInfo> = {");
for (const ru of Object.keys(familyMethods).sort((a, b) => a.localeCompare(b, "ru"))) {
  const o = familyMethods[ru];
  lines.push(`  ${JSON.stringify(ru)}: {`);
  lines.push(`    en: ${JSON.stringify(o.en)},`);
  lines.push(`    methods: {`);
  for (const [mru, mm] of Object.entries(o.methods)) {
    lines.push(
      `      ${JSON.stringify(mru)}: { en: ${JSON.stringify(mm.en)}, ret: ${JSON.stringify(mm.ret)}, params: ${JSON.stringify(mm.params)} },`,
    );
  }
  lines.push("    },");
  if (o.props && Object.keys(o.props).length > 0) {
    lines.push(`    props: {`);
    for (const [pru, pp] of Object.entries(o.props)) {
      lines.push(`      ${JSON.stringify(pru)}: { en: ${JSON.stringify(pp.en)}, ret: ${JSON.stringify(pp.ret)} },`);
    }
    lines.push("    },");
  }
  lines.push("  },");
}
lines.push("};");
lines.push("");
lines.push("/** Глобальные процедуры и функции платформы (`ТекущаяДата()`, `НачалоМесяца(…)`). */");
lines.push("export const PLATFORM_GLOBALS: Record<string, PlatformMethodInfo> = {");
for (const ru of Object.keys(globalMethods).sort((a, b) => a.localeCompare(b, "ru"))) {
  const m = globalMethods[ru];
  lines.push(
    `  ${JSON.stringify(ru)}: { en: ${JSON.stringify(m.en)}, ret: ${JSON.stringify(m.ret)}, params: ${JSON.stringify(m.params)} },`,
  );
}
lines.push("};");
lines.push("");
lines.push("/** Встроенные перечисления платформы (`ВидГраницы`, `РежимЗаписиДокумента`, …). */");
lines.push("export const PLATFORM_ENUMS: Record<string, { en: string; values: string[] }> = {");
for (const ru of Object.keys(enums).sort((a, b) => a.localeCompare(b, "ru"))) {
  const e = enums[ru];
  lines.push(`  ${JSON.stringify(ru)}: { en: ${JSON.stringify(e.en)}, values: ${JSON.stringify(e.values)} },`);
}
lines.push("};");
lines.push("");
writeFileSync(outPath, lines.join("\n"), "utf8");
console.error(`объектов: ${Object.keys(out).length}, перечислений: ${Object.keys(enums).length}`);
