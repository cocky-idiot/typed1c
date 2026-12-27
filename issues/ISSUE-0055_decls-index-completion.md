---
type: bug
status: closed
---

# ISSUE-0055 — Автодополнение «отваливается» по времени: декларации разбирались заново на каждый запрос

## Проблема

После добавления общих модулей подсказки стали приходить через секунды /
не приходить вовсе. Причина: `managerPathItems` → `aliasStructItems` (и
`managerMembers`/`referenceMembers`/`typeObjectItems`) разбирали **тексты**
`decls` (`parse`) на **каждый** запрос подсказки: `decls.tsl` на УТ —
48 тыс. строк (~2–5 с на разбор). Любое `Имя.` у не-менеджера (переменная,
общий модуль) уходило в этот путь.

Плюс полная проверка с декларациями (синхронная, ~2 с) запускалась сразу
после `didChange` и блокировала запрос подсказки.

## Решение

- `src/lsp/decls-index.ts` (новый): `DeclsIndex` — индекс по **разобранным**
  файлам деклараций (алиасы/структуры, `#1c`-привязки с исходным написанием,
  функции модулей). `declsIndexOf(decls)` принимает `DeclsIndex` или сырой
  массив текстов (разбор один раз на массив — `WeakMap`).
- `src/lsp/manager-methods.ts`, `src/lsp/completion.ts`: `managerMembers`,
  `referenceMembers`, `managerPathItems`, `aliasStructItems`,
  `collectionObjects`, `typeObjectItems` работают по индексу
  (`DeclsLike = readonly string[] | DeclsIndex`) — без разбора текста.
- `src/lsp/server.ts`: `declsIndex()` (из `this.decls()`) передаётся во все
  подсказки; полная проверка после `didChange` — с debounce (100 мс,
  `fullCheckTimers`), чтобы не блокировать подсказки во время набора;
  `didOpen`/`didChange` больше не ставят проверку перед completion.
- `src/lsp/decls-format.ts`: компактный кеш (`CACHE_VERSION = 4`) хранит
  и **функции модулей** (`Функция X_Метод(…): Тип`) — методы менеджеров
  появляются и из кеша; восстановленные функции помечены `declStub: true`
  (`src/ast/nodes.ts`), чекер их тела не проверяет (`checkModule`).

## Замеры (decls.tsl УТ, 48 тыс. строк)

- `managerPathItems` (`ОбщегоНазначенияКлиентСервер.`): 4.8 с → 1 мс;
- `managerPathItems` (`Справочники.X.`): 2.8 с → 26 мс;
- completion сразу после `didOpen` (раньше блокировался проверкой): 3.7 с → 40 мс;
- кеш деклараций с функциями: восстановление ~280 мс.

## Тесты

`test/decls-index.test.ts` (4: индекс, `managerMembers`/`referenceMembers`
по индексу, `managerPathItems` менеджер + общий модуль, компактный кеш
сохраняет функции). Итого 448/448.
