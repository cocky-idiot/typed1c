import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));

const DECLS = `
Тип НоменклатураСсылка = Структура<{ Артикул: Строка, Наименование: Строка }>;
#1c СправочникСсылка.Номенклатура = НоменклатураСсылка;
`;

const SRC = `Процедура Показать(Артикулы: Массив<Строка>)
	Запрос = Новый Запрос;
	Запрос.Текст = "ВЫБРАТЬ
	               |	Номенклатура.Ссылка КАК Номенклатура,
	               |	Номенклатура.Артикул КАК Артикул
	               |ИЗ
	               |	Справочник.Номенклатура КАК Номенклатура
	               |ГДЕ
	               |	Номенклатура.Артикул В (&Артикулы)";

	Запрос.УстановитьПараметр("Артикулы", Артикулы);
	Выборка = Запрос.Выполнить().Выбрать();
	Пока Выборка.Следующий() Цикл
		Артикул = Выборка.Артикул;             // Строка
		Плохо: Число = Выборка.Артикул;        // E3000
		Опечатка = Выборка.Артикула;           // E3032
	КонецЦикла;
КонецПроцедуры
`;

function runCheck(): { code: number; out: string } {
  const dir = mkdtempSync(join(tmpdir(), "tsl-cli-q-"));
  const decls = join(dir, "decls.tsl");
  const src = join(dir, "m.tsl");
  writeFileSync(decls, DECLS, "utf8");
  writeFileSync(src, SRC, "utf8");
  try {
    const out = execFileSync(process.execPath, [CLI, "check", src, "--decls", decls, "--strict"], {
      encoding: "utf8",
      stdio: "pipe",
    });
    return { code: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { code: err.status ?? 1, out: (err.stdout ?? "") + (err.stderr ?? "") };
  }
}

test("tsl check --decls: колонки литерала «ВЫБРАТЬ» типизированы (как в LSP/playground)", () => {
  const r = runCheck();
  assert.equal(r.code, 1);
  assert.match(r.out, /E3032.*Артикула/);
  assert.match(r.out, /E3000.*Плохо.*Строка/);
  // «Номенклатура.Ссылка» и «Номенклатура.Артикул» — без предупреждений «открытой» выборки.
  assert.doesNotMatch(r.out, /W3081/);
});
