// Провайдер автодополнения поверх LanguageClient.
//
// VS Code не всегда запрашивает подсказки у собственного LSP-клиента сам.
// Регистрируем `registerCompletionItemProvider` и отдаём результат из того же
// `LanguageClient` (`sendRequest`): один процесс, один кеш, без второго моста.

const vscode = require("vscode");

const LANGUAGE_ID = "tsl";

/** Позиция после точки: `Числа.От` → `Числа.` (сервер сам разберёт приёмник). */
function memberPosition(document, position) {
  const line = document.lineAt(position.line).text;
  const { character } = position;
  if (character > 0 && line[character - 1] === ".") return position;
  const dot = line.lastIndexOf(".");
  if (dot < 0) return position;
  // Точка должна быть перед Курсором, а между ними — только буквы (набор члена).
  if (!/^[A-Za-zА-Яа-яЁё_0-9]*$/u.test(line.slice(dot + 1, character))) return position;
  return new vscode.Position(position.line, dot + 1);
}

/** Ответ сервера → `CompletionItem[]` VS Code. */
function toItems(items) {
  return items.map((i) => {
    const item = new vscode.CompletionItem(i.label, vscode.CompletionItemKind.Field);
    item.detail = i.detail;
    item.filterText = i.filterText ?? i.label;
    if (i.insertText) item.insertText = i.insertText;
    if (i.sortText) item.sortText = i.sortText;
    // Подсветка совпадения формируется VS Code по `label`; для методов 1С
    // с кириллицей важно сохранить регистр — `filterText` с ним же.
    return item;
  });
}

/**
 * Настроить провайдер.
 * `getClient` — текущий `LanguageClient` (может быть null до старта);
 * `log` — запись в канал «Typed BSL».
 */
function activateCompletion(context, getClient, log) {
  const selector = [{ language: LANGUAGE_ID }, { language: "bsl" }];
  const provider = vscode.languages.registerCompletionItemProvider(
    selector,
    {
      async provideCompletionItems(document, position) {
        const client = getClient();
        if (!client) return [];
        const at = memberPosition(document, position);
        const t0 = Date.now();
        try {
          const res = await client.sendRequest("textDocument/completion", {
            textDocument: { uri: document.uri.toString() },
            position: { line: at.line, character: at.character },
          });
          const raw = Array.isArray(res) ? res : res?.items ?? [];
          log(
            `completion (${at.line}:${at.character}) → ${raw.length} за ${Date.now() - t0} мс${raw.length ? ": " + raw.slice(0, 5).map((i) => i.label).join(", ") : ""}`,
          );
          return toItems(raw);
        } catch (e) {
          log(`completion: ошибка ${(e && e.stack) || e}`);
          return [];
        }
      },
    },
    ".",
  );
  context.subscriptions.push(provider);
}

module.exports = { activateCompletion };
