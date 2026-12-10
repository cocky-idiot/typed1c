// Self-contained editor for the playground: a textarea overlaid by a
// highlighted <pre>. Supports tabs, and exposes the cursor position so the
// panel can jump to a diagnostic. No external dependencies.

const KEYWORDS = [
  "функция", "процедура", "конецфункции", "конецпроцедуры", "экспорт", "перем",
  "если", "тогда", "иначеесли", "иначе", "конецесли", "пока", "цикл", "конеццикла",
  "для", "каждого", "из", "по", "возврат", "прервать", "продолжить", "попытка",
  "исключение", "конецпопытки", "новый", "тип", "знач", "неопределено", "null",
  "истина", "ложь", "и", "или", "не",
];

const TYPES = [
  "число", "строка", "булево", "дата", "массив", "соответствие",
  "таблицазначений", "структура", "любой", "неизвестный",
];

const KEY_RE = new RegExp(`(?<![\\p{L}\\p{N}_])(${KEYWORDS.join("|")})(?![\\p{L}\\p{N}_])`, "giu");
const TYPE_RE = new RegExp(`(?<![\\p{L}\\p{N}_])(${TYPES.join("|")})(?![\\p{L}\\p{N}_])`, "giu");

export function createEditor(opts) {
  const { textarea, highlight, numbers, onChange } = opts;

  function escapeHtml(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function highlightLine(line) {
    let html = escapeHtml(line);
    // Avoid highlighting inside string literals (simple approach: split on quotes).
    const parts = html.split(/"([^"]*)"/g);
    return parts
      .map((part, i) => {
        if (i % 2 === 1) return `<span class="tok-str">"${part}"</span>`;
        let out = part;
        out = out.replace(KEY_RE, '<span class="tok-kw">$1</span>');
        out = out.replace(TYPE_RE, '<span class="tok-type">$1</span>');
        out = out.replace(/(?<![\\p{L}\\p{N}_])(\d+(?:\.\d+)?)/gu, '<span class="tok-num">$1</span>');
        out = out.replace(/(&quot;|&amp;|&lt;|&gt;)/g, "$1");
        out = out.replace(/\b(Истина|Ложь|Неопределено)\b/gi, '<span class="tok-lit">$1</span>');
        return out;
      })
      .join("");
  }

  function render() {
    const text = textarea.value;
    const lines = text.split("\n");
    highlight.innerHTML = lines.map(highlightLine).join("\n") + "\n";
    if (numbers) {
      numbers.textContent = lines.map((_, i) => i + 1).join("\n");
    }
    if (onChange) onChange(text);
  }

  textarea.addEventListener("input", render);
  textarea.addEventListener("scroll", () => {
    highlight.scrollTop = textarea.scrollTop;
    highlight.scrollLeft = textarea.scrollLeft;
    if (numbers) numbers.scrollTop = textarea.scrollTop;
  });
  textarea.addEventListener("keydown", (e) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      textarea.setRangeText("\t", start, end, "end");
      render();
    }
  });

  return {
    setText(text) {
      textarea.value = text;
      render();
    },
    getText() {
      return textarea.value;
    },
    /** Place the cursor at a 1-based (line, column). */
    focusAt(line, column) {
      const lines = textarea.value.split("\n");
      let offset = 0;
      for (let i = 0; i < Math.min(line - 1, lines.length); i++) offset += lines[i].length + 1;
      offset += Math.min(column - 1, (lines[line - 1] ?? "").length);
      textarea.focus();
      textarea.setSelectionRange(offset, offset);
      // Roughly center the line.
      const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 20;
      textarea.scrollTop = Math.max(0, (line - 3) * lineHeight);
      highlight.scrollTop = textarea.scrollTop;
      if (numbers) numbers.scrollTop = textarea.scrollTop;
    },
    render,
  };
}
