---
type: feature
status: closed
---

# ISSUE-0001 — Плагин VS Code: один LSP через vscode.LanguageClient

Из `drafts/review.md` и `drafts/vscode-plugin-migration.md` (Путь A).

## Проблема

Плагин поднимает **два независимых процесса** `tsl lsp`:
`lsp-client.js` (`TslLspClient`, диагностика) и `completion-provider.js`
(`CompletionBridge`, completion + hover). Мост вручную пишет JSON-RPC,
шлёт **полный текст** на каждое изменение, без инкрементальности и без отмены.
Следствие: тормоза автодополнения и hover (единицы секунд), рассинхрон
состояний, двойная память.

Мост появился из-за ложной гипотезы («VS Code не рендерит completion от чужого
LSP»); настоящей причиной был баг `ReferenceError: log is not defined`. Баг
исправлен, мост остался архитектурой.

## Решение

Один штатный `vscode.LanguageClient` на всё: диагностика, completion, hover,
definition. Самодельные `TslLspClient` и `CompletionBridge` удаляются.

## Критерии приёмки

- В `ps` — один процесс `tsl lsp` на открытый `.tsl`.
- Диагностика, `Ctrl+Space`, hover работают как раньше.
- `.vsix` через `vsce` ставится на чистую машину и работает без ручных шагов.
- `npm test` — 298+ зелёных.

## Заметки

- `vscode-languageclient` — зависимость расширения (`^9`; у нас `engines.vscode: ^1.85.0`).
- Сборка `.vsix` — через `@vscode/vsce` (dev-зависимость), а не ручной `zip`.
- Лог сервера (`stderr`) — в канал «Typed BSL».


## Закрыто

2026-12-16. Свод в `integration/ISSUE-0017_union-active`:

- один `vscode.LanguageClient` на всё; `TslLspClient` и `CompletionBridge` удалены;
- `args` (`--decls`, `--compat`) передаются в `server.run` (раньше сервер
  запускался без деклараций → ложные W3080/W3090);
- снят `onNotification("textDocument/publishDiagnostics")` из клиента — он
  перетирал штатный `handleDiagnostics` LanguageClient, диагностика не доходила;
- тонкий провайдер подсказок через тот же клиент; `dev-sync.sh`; `launch.json`;
- `npm test` — 307/307.
