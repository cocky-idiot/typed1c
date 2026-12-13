import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = join(here, "..", "..");

/** Декларации для фикстуры: справочник «Склады» без выгрузки УТ. */
function miniDecls(): string {
  const file = join(mkdtempSync(join(tmpdir(), "tsl-decls-")), "decls.tsl");
  writeFileSync(
    file,
    [
      "Тип СкладыСсылка = Структура<{ Наименование: Строка, Код: Строка }>;",
      "#1c СправочникСсылка.Склады = СкладыСсылка;",
      "#1c Справочники.Склады = СкладыСсылка;",
      "",
    ].join("\n"),
    "utf8",
  );
  return file;
}

/** Прогнать галерею по фикстуре и вернуть её данные. */
function gallery(source: string, decls: string): { title: string; items: { label: string }[] }[] {
  const dir = mkdtempSync(join(tmpdir(), "tsl-gallery-"));
  const file = join(dir, "completion.tsl");
  writeFileSync(file, source, "utf8");
  let failed = false;
  try {
    execFileSync(process.execPath, [join(repo, "scripts", "completion-gallery.mjs"), file, "--decls", decls, "--out", dir], {
      encoding: "utf8",
    });
  } catch {
    failed = true;
  }
  const dataFile = readdirSync(dir).find((n) => n.endsWith(".js"));
  assert.ok(dataFile, "галерея не создана");
  const raw = readFileSync(join(dir, dataFile!), "utf8");
  const json = raw.slice(raw.indexOf("["), raw.lastIndexOf("]") + 1);
  const result = JSON.parse(json) as { title: string; items: { label: string }[] }[];
  assert.ok(failed === result.some((c) => c.items.length === 0), "код возврата не совпал с пустыми случаями");
  return result;
}

test("автодополнение в реальных местах: методы и поля находятся", () => {
  // Фикстура лежит в исходниках (dist сборка копирует только .js).
  const source = readFileSync(join(repo, "test", "fixtures", "real-code", "completion.tsl"), "utf8");
  const cases = gallery(source, miniDecls());
  assert.equal(cases.length, 3);
  const labels = cases.map((c) => c.items.map((i) => i.label));
  assert.ok(labels[0]!.includes("Отобразить"), JSON.stringify(labels[0]));
  // Тип метаданных найден (полный набор методов менеджера — в decls-e2e).
  assert.ok(labels[1]!.length > 0, JSON.stringify(labels[1]));
  assert.ok(labels[2]!.includes("Цена"), JSON.stringify(labels[2]));
});
