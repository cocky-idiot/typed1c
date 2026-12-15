---
type: refactor
status: open
---

# ISSUE-0017 — Сводная ветка активных работ (integration)

Общий предок активных веток — `master` (`35cebae`). От него создана ветка
`integration/ISSUE-0017_union-active`, в которую влиты все активные ветки:

- `feature/ISSUE-0001_vscode-languageclient` — плагин VS Code на одном
  `vscode.LanguageClient`, провайдер подсказок, dev-sync, `launch.json`;
- `bugfix/ISSUE-0014_unknown-function-call` — W3100/E3012 (вызов неизвестной
  функции);
- `bugfix/ISSUE-0015_unknown-var` — W3101/E3013 (неизвестное имя), видимость
  имён по рутине, ISSUE-0016 в бэклог;
- плюс коммит `6862bb9` (ISSUE-0001): передача `args` (`--decls`, `--compat`)
  в LanguageClient (сервер запускался без деклараций → ложные W3080/W3090),
  снятие перехвата `publishDiagnostics`.

Ветки `bugfix/ISSUE-0013_lazy-return-in-diagnostics` и
`bugfix/ISSUE-0013b_isTopLevel` были пустыми (указывали на `e5172b8`) и
удалены.

В `master` **не влито** (код сырой).

## Текущее состояние

- тесты: 307/307;
- `npm run build` — ОК;
- установленная копия расширения синхронизирована, сервер перезапущен.

## Открыто

- ISSUE-0016 — остальные «молчаливые» `T.ANY` в checker (6 мест).
