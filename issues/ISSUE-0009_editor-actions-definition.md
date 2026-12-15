---
type: refactor
status: open
---

# ISSUE-0009 — Редактор: code actions и рабочий go-to-definition

Из `drafts/improvements.md` и `drafts/review.md`.

## Проблема

`definitionProvider`/`codeActionProvider` объявлены, но code actions пустые,
go-to-definition местами заглушка. Это недоведённое до «продукта» поведение редактора.

## Решение

- Code actions: «добавить аннотацию типа», «подключить декларации»,
  «перейти к определению типа».
- Go-to-definition на поле структуры и колонку запроса — реальный переход.
- Ссылка на справку по коду диагностики (`E3032` и т.п.).

## Критерии приёмки

- В `.tsl` работают code actions и переход к определению для реквизита/колонки.
