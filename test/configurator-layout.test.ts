import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { detectLayout, loadProject, modulesDir } from "../src/cli/build-project.js";

const CLI = fileURLToPath(new URL("../src/cli/build.js", import.meta.url));

/** Выгрузка конфигуратора: `Обработка/Обработка/Ext/ObjectModule.bsl`. */
function configuratorProject(): string {
  const root = mkdtempSync(join(tmpdir(), "tsl-cfg-"));
  const objectDir = join(root, "ВнешняяОбработка", "ВнешняяОбработка");
  mkdirSync(join(objectDir, "Ext"), { recursive: true });
  writeFileSync(join(root, "ВнешняяОбработка.xml"), "<MetaDataObject/>", "utf8");
  writeFileSync(join(objectDir, "Ext", "ObjectModule.bsl"), "Процедура П()\n\tХ = 1;\nКонецПроцедуры\n", "utf8");
  writeFileSync(join(root, "tsl.json"), JSON.stringify({ compat: true }), "utf8");
  return root;
}

function run(root: string, args: string[]): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, [CLI, ...args], { cwd: root, encoding: "utf8", stdio: "pipe" });
    return { code: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { code: err.status ?? 1, out: (err.stdout ?? "") + (err.stderr ?? "") };
  }
}

test("раскладка конфигуратора: модули в tsl/, исходники в tsl/", () => {
  const root = configuratorProject();
  assert.equal(detectLayout(root), "configurator");
  assert.equal(modulesDir(root), root);
  assert.equal(loadProject(root).tslDir, join(root, "tsl"));
});

test("захват и сборка модуля объекта выгрузки конфигуратора", () => {
  const root = configuratorProject();
  const bsl = join(root, "ВнешняяОбработка", "ВнешняяОбработка", "Ext", "ObjectModule.bsl");
  const adopt = run(root, ["adopt", bsl]);
  assert.equal(adopt.code, 0, adopt.out);
  // Зеркальный `tsl/` повторяет `src/` EDT или, для выгрузки конфигуратора,
  // — сам корень; путь не угадываем, а берём из сообщения `adopt`.
  const tsl = /→ (.+)$/m.exec(adopt.out.trim())![1]!.trim();
  assert.ok(tsl.endsWith("ObjectModule.tsl"), adopt.out);
  assert.match(readFileSync(tsl, "utf8"), /Х = 1;/);
  writeFileSync(tsl, "Процедура П()\n\tХ = 2;\nКонецПроцедуры\n", "utf8");
  const build = run(root, ["build", "."]);
  assert.equal(build.code, 0, build.out);
  assert.match(readFileSync(bsl, "utf8"), /Х = 2;/);
});
