import { compile } from "../dist/src/compile.js";
import { analyze, typeAtObservations } from "../dist/src/lsp/type-at-position.js";
import { createEditor } from "./editor.js";
import { queryColumns, renderColumnTable, formatColumnType, queryModel } from "./query-demo.js";
import { parseQuery } from "../dist/src/tooling/query.js";

const EXAMPLES = {
  "Типы и структуры": `Тип СтрокаЗаказа = Структура<{ Код: Строка, Скидка?: Число }>;

Функция РассчитатьСумму(Цена: Число, Количество: Число): Число
	Сумма: Число = Цена * Количество;
	Возврат Сумма;
КонецФункции

Процедура Демонстрация(Заказ: СтрокаЗаказа)
	Строки: Массив<Строка> = Новый Массив;
	Строки.Добавить(Заказ.Код);

	Индексы: Соответствие<Строка, Число> = Новый Соответствие;
	Индексы.Вставить("Всего", РассчитатьСумму(10, 2));

	Текст: Строка | Неопределено = Заказ.Код;
	Если Текст = Неопределено Тогда
		Текст = "—";
	КонецЕсли;

	Для Каждого Строка Из Строки Цикл
		Если Строка = "" Тогда
			Продолжить;
		КонецЕсли;
		Прервать;
	КонецЦикла;
КонецПроцедуры
`,
  "Вывод типов": `Функция Сумма(А: Число, Б: Число)
	Возврат А + Б;
КонецФункции

Функция Верхний(Текст: Строка)
	Возврат СтрВРег(Текст);
КонецФункции

Процедура Тест()
	// Тип возврата Сумма выведен как Число
	X: Число = Сумма(1, 2);
	// Тип возврата Верхний выведен как Строка
	S: Строка = Верхний("abc");
КонецПроцедуры
`,
  "Ошибки типов": `Функция Сложить(a: Число, b: Число): Число
	Возврат a + b;
КонецФункции

Процедура Тест()
	Результат: Число = Сложить("один", 2);
	Пример: Массив<Строка> = Новый Массив;
	Пример.Добавить(42);
КонецПроцедуры
`,
  "Дженерики": `Функция Первый<T>(Элементы: Массив<T>): T
	Возврат Элементы.Получить(0);
КонецФункции

Тип Пара<A, B> = Структура<{ Первый: A, Второй: B }>;

Процедура Тест()
	Числа: Массив<Число> = Новый Массив;
	X: Число = Первый(Числа);
	// Ошибка: Первый(Числа) выводится как Число, не Строка
	Y: Строка = Первый(Числа);
КонецПроцедуры
`,
  "Типы запроса": `Процедура ПоказатьОстатки()
	// Наведите курсор на имена в «Запрос» — плашка сверху покажет тип.
	// Внизу — таблица колонок для каждого литерала «ВЫБРАТЬ …».
	Текст = "ВЫБРАТЬ
		|	Т.Номенклатура КАК Номенклатура,
		|	Т.Количество КАК Количество,
		|	ВЫРАЗИТЬ(Т.Цена КАК ЧИСЛО(15, 2)) КАК Цена,
		|	ВЫБОР КОГДА Т.Количество > 0 ТОГДА ИСТИНА ИНАЧЕ ЛОЖЬ КОНЕЦ КАК Есть,
		|	ЕСТЬNULL(Т.Сумма, 0) КАК Сумма
		|ИЗ Документ.ЗаказКлиента.Товары КАК Т";

	Запрос = Новый Запрос(Текст);
	Выборка = Запрос.Выполнить().Выбрать();
	Пока Выборка.Следующий() Цикл
		// Наведите курсор на поле — плашка покажет тип колонки
		Номенклатура: СправочникСсылка.Номенклатура = Выборка.Номенклатура;
		Количество: Число = Выборка.Количество;
	КонецЦикла;

	// Второй запрос — литерал прямо в конструкторе:
	//   Запрос2.Выполнить().Выбрать().Артикул → Строка
	Запрос2 = Новый Запрос("ВЫБРАТЬ Н.Артикул КАК Артикул, Н.Наименование КАК Наименование
		|ИЗ Справочник.Номенклатура КАК Н");
КонецПроцедуры
`,
  "Замыкания и сортировка": `// Лямбда захватывает внешнее Соответствие (контекст-объект в .bsl).
Функция Отфильтровать(Артикулы: Массив<Строка>): Массив<Строка>
	ЕстьВБазе = Новый Соответствие<Строка, Число>();
	ЕстьВБазе.Вставить("A-1", 100);
	Возврат Артикулы.Отфильтровать((артикул) => ЕстьВБазе.Получить(артикул) <> Неопределено);
КонецФункции

// Блочная лямбда в Сортировать и арифметика дат.
Процедура Пример(Числа: Массив<Число>)
	Шаг = 10;
	Отс = Числа.Сортировать((a, b) => {
		Возврат (a + Шаг) - (b + Шаг);
	});
	Х = КонецДня(ТекущаяДата() - 86400);
	Итог: Число = 0;
КонецПроцедуры
`,
  "Запрос": `Процедура ЗагрузитьДанные(Текст: Строка)
	Запрос: Запрос = Новый Запрос;
	Запрос.Текст = Текст;

	Результат: РезультатЗапроса = Запрос.Выполнить();
	Выборка: ВыборкаИзРезультатаЗапроса = Результат.Выбрать();

	Пока Выборка.Следующий() Цикл
		Сообщить(Выборка.Номенклатура);
	КонецЦикла;

	ТЗ: ТаблицаЗначений = Результат.Выгрузить();
	Строк: Число = ТЗ.Количество();
КонецПроцедуры
`,
};

const state = {
  strict: false,
  showMap: true,
  timer: 0,
  observations: [],
};

const QUERY_LITERAL = /"\s*ВЫБРАТЬ/;

const els = {
  input: document.getElementById("input"),
  inputHighlight: document.getElementById("input-highlight"),
  inputNumbers: document.getElementById("input-numbers"),
  output: document.getElementById("output"),
  outputPanel: document.getElementById("output-panel"),
  diagnostics: document.getElementById("diagnostics"),
  queryPanel: document.getElementById("query-panel"),
  queryList: document.getElementById("query-list"),
  status: document.getElementById("status"),
  strict: document.getElementById("strict"),
  example: document.getElementById("example"),
  share: document.getElementById("share"),
  clear: document.getElementById("clear"),
  typePill: document.getElementById("type-pill"),
  typeName: document.getElementById("type-name"),
  typeValue: document.getElementById("type-value"),
  typeFullValue: document.getElementById("type-full-value"),
};

const editor = createEditor({
  textarea: els.input,
  highlight: els.inputHighlight,
  numbers: els.inputNumbers,
  onChange: () => scheduleCompile(),
});

function escapeHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Разбор всех литералов `"ВЫБРАТЬ …"` в исходнике: колонки и их типы. */
function renderQueryTypes(source) {
  if (!els.queryPanel || !els.queryList) return;
  const blocks = [];
  const re = /"([^"]*(?:""[^"]*)*)"/g;
  let m;
  while ((m = re.exec(source)) !== null) {
    const raw = m[1].replace(/""/g, '"').replace(/\n\s*\|/g, "\n");
    if (!QUERY_LITERAL.test('"' + raw)) continue;
    if (!/^\s*ВЫБРАТЬ/i.test(raw)) continue;
    blocks.push(raw);
  }
  if (blocks.length === 0) {
    els.queryPanel.classList.add("hidden");
    return;
  }
  els.queryPanel.classList.remove("hidden");
  els.queryList.innerHTML = blocks
    .map((text, i) => {
      const parsed = parseQuery(text, queryModel);
      const rows = parsed.columns
        .map(
          (c) =>
            `<tr><td>${escapeHtml(c.name)}</td><td><code>${escapeHtml(formatColumnType(c.type))}</code></td></tr>`,
        )
        .join("");
      const title = text.replace(/\s+/g, " ").trim().slice(0, 90);
      return `<details${i === 0 ? " open" : ""}>
        <summary>Запрос ${i + 1}: <code>${escapeHtml(title)}…</code></summary>
        <table class="query-columns"><thead><tr><th>Колонка</th><th>Тип</th></tr></thead><tbody>${rows}</tbody></table>
      </details>`;
    })
    .join("");
}

function scheduleCompile() {
  clearTimeout(state.timer);
  state.timer = setTimeout(doCompile, 120);
}

function renderOutput(bsl) {
  const lines = bsl.split("\n");
  els.output.innerHTML = lines
    .map((line, i) => {
      const n = i + 1;
      return `<div class="ln"><span class="ln-no">${n}</span><span class="ln-code">${escapeHtml(line)}</span></div>`;
    })
    .join("");
}

function doCompile() {
  const source = editor.getText();
  let result;
  try {
    result = compile(source, { file: "playground.tsl", strict: state.strict, queryColumns });
    state.observations = analyze(source, {
      file: "playground.tsl",
      strict: state.strict,
      queryColumns,
    }).observations;
  } catch (e) {
    state.observations = [];
    els.typePill.classList.add("hidden");
    els.status.textContent = "Внутренняя ошибка компилятора";
    els.status.className = "status status-error";
    els.diagnostics.innerHTML = `<div class="diag diag-error"><span></span><span></span><span class="diag-msg">${escapeHtml(
      String(e && e.message ? e.message : e),
    )}</span></div>`;
    return;
  }

  const errors = result.diagnostics.filter((d) => d.severity === "error");
  const warnings = result.diagnostics.filter((d) => d.severity !== "error");

  if (errors.length > 0) {
    els.outputPanel.classList.add("hidden");
    els.status.textContent =
      `Ошибок: ${errors.length}` + (warnings.length ? `, предупреждений: ${warnings.length}` : "");
    els.status.className = "status status-error";
  } else {
    els.outputPanel.classList.remove("hidden");
    renderOutput(result.bsl);
    els.status.textContent =
      `OK${warnings.length ? ` (предупреждений: ${warnings.length})` : ""} · строк BSL: ${result.bsl.split("\n").length - 1}`;
    els.status.className = "status status-ok";
  }

  renderQueryTypes(source);

  els.diagnostics.innerHTML = result.diagnostics
    .map((d) => {
      const sev = d.severity === "error" ? "diag-error" : "diag-warn";
      const pos = `${d.span.start.line}:${d.span.start.column}`;
      return `<div class="diag ${sev}" data-line="${d.span.start.line}" data-col="${d.span.start.column}">
        <span class="diag-code">${escapeHtml(d.code)}</span>
        <span class="diag-pos">${pos}</span>
        <span class="diag-msg">${escapeHtml(d.message)}</span>
      </div>`;
    })
    .join("");
}

/**
 * Show the inferred type of the expression at the cursor (post-narrowing).
 * Toggled by cursor moves, independent from compilation.
 */
function updateTypePill() {
  const source = editor.getText();
  const offset = els.input.selectionStart;
  if (offset == null) {
    els.typePill.classList.add("hidden");
    return;
  }
  // Collapse the caret to a single point for the lookup.
  const hit = typeAtObservations(source, state.observations, offset);
  if (!hit) {
    // Also try the character just before the caret (`x|` → `x`).
    const prev = typeAtObservations(source, state.observations, Math.max(0, offset - 1));
    if (prev) {
      renderPill(prev);
      return;
    }
    els.typePill.classList.add("hidden");
    return;
  }
  renderPill(hit);
}

function renderPill(hit) {
  els.typeName.textContent = hit.name ? hit.name : "выражение";
  // Short type in the header (ellipsized if long) and the full one in tooltip.
  els.typeValue.textContent = hit.type;
  const full = hit.name ? `${hit.name}: ${hit.type}` : hit.type;
  els.typeFullValue.textContent = full;
  els.typePill.classList.remove("hidden");
}

["click", "keyup", "select", "input"].forEach((evt) => {
  els.input.addEventListener(evt, () => setTimeout(updateTypePill, 0));
});
document.addEventListener("selectionchange", () => {
  if (document.activeElement === els.input) updateTypePill();
});

els.diagnostics.addEventListener("click", (e) => {
  const target = e.target.closest(".diag");
  if (!target) return;
  editor.focusAt(Number(target.dataset.line), Number(target.dataset.col));
});

for (const name of Object.keys(EXAMPLES)) {
  const option = document.createElement("option");
  option.value = name;
  option.textContent = name;
  els.example.appendChild(option);
}

els.example.addEventListener("change", () => {
  editor.setText(EXAMPLES[els.example.value]);
  doCompile();
});

els.strict.addEventListener("change", () => {
  state.strict = els.strict.checked;
  doCompile();
});

els.clear.addEventListener("click", () => {
  if (!confirm("Очистить код?")) return;
  editor.setText("");
  doCompile();
});

els.share.addEventListener("click", () => {
  const encoded = encodeURIComponent(editor.getText());
  history.replaceState(null, "", `#code=${encoded}`);
  const done = () => {
    els.share.textContent = "Ссылка скопирована";
    setTimeout(() => (els.share.textContent = "Поделиться"), 1500);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(location.href).then(done, () => prompt("Скопируйте ссылку:", location.href));
  } else {
    prompt("Скопируйте ссылку:", location.href);
  }
});

function loadInitial() {
  const hash = location.hash;
  if (hash.startsWith("#code=")) {
    try {
      editor.setText(decodeURIComponent(hash.slice("#code=".length)));
      return;
    } catch {
      /* fall through */
    }
  }
  const first = Object.keys(EXAMPLES)[0];
  els.example.value = first;
  editor.setText(EXAMPLES[first]);
}

loadInitial();
doCompile();

export { EXAMPLES };
