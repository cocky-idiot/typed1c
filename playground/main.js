import { compile } from "../dist/src/compile.js";
import { createEditor } from "./editor.js";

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
};

const els = {
  input: document.getElementById("input"),
  inputHighlight: document.getElementById("input-highlight"),
  inputNumbers: document.getElementById("input-numbers"),
  output: document.getElementById("output"),
  outputPanel: document.getElementById("output-panel"),
  diagnostics: document.getElementById("diagnostics"),
  status: document.getElementById("status"),
  strict: document.getElementById("strict"),
  example: document.getElementById("example"),
  share: document.getElementById("share"),
  clear: document.getElementById("clear"),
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
    result = compile(source, { file: "playground.tsl", strict: state.strict });
  } catch (e) {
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
