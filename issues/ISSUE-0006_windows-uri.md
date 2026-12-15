---
type: bug
status: closed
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


## Закрыто

2026-12-16, ветка `bugfix/ISSUE-0006_windows-uri`.

- `uriToPath` (`src/lsp/server.ts`): `file:///C:/…` → `C:/…` (и `c%3A` → `c:`),
  UNC `file://server/share` → `\\server\share\…`, Unix-пути как раньше;
  экспортирована, тесты в `test/windows-compat.test.ts`.
- CRLF: `.tsl` с `\r\n` теперь даёт `.bsl` с `\r\n` (опция `eol` в
  `EmitOptions`/`CompileOptions`, авто по исходнику) — Windows/EDT без шума.
- Плагин: `typedBsl.cliRoot` по умолчанию `""` (автопоиск): настройка →
  рядом с расширением → `node_modules/typed1c` рабочей области →
  `~/projects/typed1c` → cwd. Работает без Linux-путей.
- `scripts/gen-platform-methods.mjs`: авто-поиск `shcntx_ru.hbk` (Linux
  `/opt/1cv8/…`, Windows `Program Files\1cv8\…`), выход по умолчанию —
  относительный путь от скрипта.
- `launch.json`: убран захардкоженный Linux-путь.

Тесты: `test/windows-compat.test.ts` (4), всего 360/360.
