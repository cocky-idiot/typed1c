import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../src/cli/build.js", import.meta.url));

/** Создать «проект EDT»: src/…, src/tsl/…, tsl.json. */
function project(): string {
  const root = mkdtempSync(join(tmpdir(), "tsl-proj-"));
  mkdirSync(join(root, "src", "ExternalDataProcessors", "Тест"), { recursive: true });
  mkdirSync(join(root, "src", "tsl", "ExternalDataProcessors", "Тест"), { recursive: true });
  writeFileSync(join(root, "tsl.json"), JSON.stringify({ compat: true }), "utf8");
  return root;
}

function run(root: string, args: string[]): { code: number; out: string } {
  try {
    const out = execFileSync("node", [CLI, ...args], { cwd: root, encoding: "utf8", stdio: "pipe" });
    return { code: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { code: err.status ?? 1, out: (err.stdout ?? "") + (err.stderr ?? "") };
  }
}

const MODULE = `Процедура П()
	Х = 1;
КонецПроцедуры
`;

test("adopt: .bsl → зеркальный .tsl и маркер в .bsl", () => {
  const root = project();
  const bsl = join(root, "src", "ExternalDataProcessors", "Тест", "ObjectModule.bsl");
  writeFileSync(bsl, MODULE, "utf8");
  const r = run(root, ["adopt", bsl]);
  assert.equal(r.code, 0, r.out);
  assert.equal(readFileSync(bsl, "utf8").split("\n")[0], "// Вывод tsl. Правьте .tsl, а не этот файл.");
  const tsl = join(root, "src", "tsl", "ExternalDataProcessors", "Тест", "ObjectModule.tsl");
  assert.equal(readFileSync(tsl, "utf8"), MODULE);
});

test("build: .tsl пишет зеркальный .bsl; второй раз — без изменений", () => {
  const root = project();
  const tsl = join(root, "src", "tsl", "ExternalDataProcessors", "Тест", "ObjectModule.tsl");
  writeFileSync(tsl, MODULE.replace("Х = 1;", "Х = 2;"), "utf8");
  const first = run(root, ["build", "."]);
  assert.equal(first.code, 0, first.out);
  const bsl = join(root, "src", "ExternalDataProcessors", "Тест", "ObjectModule.bsl");
  const text = readFileSync(bsl, "utf8");
  assert.ok(text.startsWith("// Вывод tsl."));
  assert.match(text, /Х = 2;/);
  const second = run(root, ["build", "."]);
  assert.match(second.out, /записано: 0/, second.out);
});

test("build: .bsl без маркера не перезаписывается (его нужно захватить)", () => {
  const root = project();
  const bsl = join(root, "src", "ExternalDataProcessors", "Тест", "ObjectModule.bsl");
  writeFileSync(bsl, "Процедура Ручная()\nКонецПроцедуры\n", "utf8");
  const tsl = join(root, "src", "tsl", "ExternalDataProcessors", "Тест", "ObjectModule.tsl");
  writeFileSync(tsl, MODULE, "utf8");
  const r = run(root, ["build", "."]);
  assert.equal(r.code, 1);
  assert.match(r.out, /написан руками/);
  assert.equal(readFileSync(bsl, "utf8"), "Процедура Ручная()\nКонецПроцедуры\n");
});

test("build --check: ничего не пишет", () => {
  const root = project();
  const tsl = join(root, "src", "tsl", "ExternalDataProcessors", "Тест", "ObjectModule.tsl");
  writeFileSync(tsl, MODULE, "utf8");
  const r = run(root, ["build", ".", "--check"]);
  assert.equal(r.code, 0, r.out);
  assert.throws(() => readFileSync(join(root, "src", "ExternalDataProcessors", "Тест", "ObjectModule.bsl")));
});
