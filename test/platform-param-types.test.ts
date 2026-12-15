import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser/parser.js";

const NOT_GENERATED =
  "данные платформенных методов не сгенерированы — выполните: npm run platform:methods (или npm run build)";

/** Checker + данные платформы (dynamic — чтобы при отсутствии данных дать понятное сообщение). */
async function loadRuntime() {
  try {
    const data = await import("../src/checker/platform-methods-data.js");
    const checker = await import("../src/checker/checker.js");
    const diagnostics = await import("../src/diagnostics.js");
    return {
      PLATFORM_METHODS: (
        data as {
          PLATFORM_METHODS: Record<
            string,
            { en: string; methods: Record<string, { en: string; ret: string; params: { name: string; type: string; optional: boolean }[] }> }
          >;
        }
      ).PLATFORM_METHODS,
      Checker: checker.Checker,
      DiagnosticBag: diagnostics.DiagnosticBag,
    };
  } catch (e) {
    if (
      String((e as Error).message).includes("platform-methods-data") ||
      (e as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND"
    ) {
      assert.fail(NOT_GENERATED);
    }
    throw e;
  }
}

async function run(src: string, strict = false): Promise<{ severity: string; code: string }[]> {
  const { Checker, DiagnosticBag } = await loadRuntime();
  const { file, diagnostics: pd } = parse("t.tsl", src);
  assert.ok(!pd.hasErrors, "parse: " + JSON.stringify(pd.items.map((d) => d.message)));
  const diagnostics = new DiagnosticBag();
  new Checker(diagnostics, { strict, compat: !strict, returnCheck: "off" }).checkModule(file);
  return diagnostics.items;
}
async function codes(src: string, strict = false): Promise<string[]> {
  return (await run(src, strict)).map((d) => d.code);
}

test("param types in generated data: Структура.Вставить(Ключ: Строка, Значение: Произвольный?)", async () => {
  const m = (await loadRuntime()).PLATFORM_METHODS["Структура"]!.methods["Вставить"]!;
  assert.equal(m.params[0]!.type, "Строка");
  assert.equal(m.params[0]!.optional, false);
  assert.equal(m.params[1]!.type, "Произвольный");
  assert.equal(m.params[1]!.optional, true);
});

test("ТаблицаЗначений.НайтиСтроки: параметр Структура, тип проверяется", async () => {
  const src = `Процедура П(Т: ТаблицаЗначений)
	Х = Т.НайтиСтроки(Новый Структура);
КонецПроцедуры`;
  assert.deepEqual(await codes(src), []);
  assert.ok(
    (await codes(`Процедура П(Т: ТаблицаЗначений)
	Х = Т.НайтиСтроки(1);
КонецПроцедуры`)).includes("W3000"),
  );
});

test("необязательный параметр: ТЗ.Найти(значение) допустим", async () => {
  const src = `Процедура П(Т: ТаблицаЗначений)
	Х = Т.Найти(1);
КонецПроцедуры`;
  assert.ok(!(await codes(src)).includes("W3050"), (await codes(src)).join(","));
});

test("строгая арность: Количество(1) — W3050, Количество() — ok", async () => {
  assert.ok(
    (await codes(`Процедура П(С: Структура)
	К = С.Количество(1);
КонецПроцедуры`)).includes("W3050"),
  );
  assert.deepEqual(
    await codes(`Процедура П(С: Структура)
	К = С.Количество();
КонецПроцедуры`),
    [],
  );
});

test("Структура.Вставить: неверный тип ключа → W3000", async () => {
  const src = `Процедура П(С: Структура)
	С.Вставить(1, 2);
КонецПроцедуры`;
  assert.ok((await codes(src)).includes("W3000"), (await codes(src)).join(","));
});
