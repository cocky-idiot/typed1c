---
type: bug
status: closed
---

# ISSUE-0022 — Дубли в автодополнении (`Вставить` ×2, поля ×2)

## Причина

В расширении было **два** провайдера подсказок на `textDocument/completion`:

1. наш `completion-provider.js` (`registerCompletionItemProvider`), все items
   с `CompletionItemKind.Field`;
2. штатный `CompletionItemFeature` `vscode-languageclient` — регистрируется,
   т.к. сервер объявляет `completionProvider` в `initialize`.

VS Code объединяет результаты обоих провайдеров; одинаковые метки с разным
`kind` (наш Field vs серверный Method/Field) не сливаются → каждый пункт
показывается дважды.

## Решение

Убран наш `CompletionItemProvider` (`completion-provider.js` удалён из
`activate`). Подсказки идут через штатный `LanguageClient`; сервер сам
разбирает позицию курсора (`memberPrefixAt`), `memberPosition`-костыль не нужен.

`dev-sync.sh` теперь удаляет из установленной копии .js, которых нет в
исходнике.

## Проверка

- сервер на `ХЗ.` → 5 unique items (`ЧислоЖоп, РазмерЖоп, Жопы, Вставить, Свойство`);
- на `ХЗ.Вст` (позиция курсора) → `memberPrefixAt` → `{ object: "ХЗ", prefix: "Вст" }`;
- тесты: 332/332.
