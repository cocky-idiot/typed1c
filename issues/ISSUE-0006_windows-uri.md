---
type: bug
status: open
---

# ISSUE-0006 — Windows: uriToPath ломается на file:///C:/…

Из `drafts/improvements.md` и `drafts/review.md`.

## Проблема

`uriToPath` в `src/lsp/server.ts` делает `uri.slice("file://".length)` → для
`file:///C:/path` получается `/C:/path` (лишний ведущий слэш, неверный путь).
Целевая аудитория (1С-разработчики) — Windows на 90%, поэтому это блокер
реальной работы.

Дополнительно: `.vsix` собирался вручную `zip`, установка проверялась только на
Code OSS/Linux.

## Решение

- Корректный разбор `file:` URI по платформе (Windows-диски, UNC-пути).
- Проверить LSP + плагин + сборку `.bsl` на Windows.
- Использовать `vscode.Uri` на клиенте вместо ручного разбора (в связке с ISSUE-0001).

## Критерии приёмки

- На Windows: открытие `.tsl`, диагностика, hover, completion и сборка `.bsl` работают.
- Есть тест на разбор `file:///C:/…` и `file:///c:/…` (регистр диска).
