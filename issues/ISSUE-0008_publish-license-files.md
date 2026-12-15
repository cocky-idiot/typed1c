---
type: feature
status: open
---

# ISSUE-0008 — Публикация: LICENSE и files в package.json

Из `drafts/review.md` (готовность к GitHub).

## Проблема

- Нет `LICENSE` — без лицензии публиковать нельзя.
- `npm pack` отдаёт 392 файла (тесты, `vscode/`, спеку) — нужен белый список.

## Решение

- `LICENSE` — MIT.
- `package.json`: `"files": ["dist", "README.md"]`, а также `license`,
  `repository`, `author`, `keywords`.
- В расширении: `license`, `repository`, `icon`.

## Критерии приёмки

- `npm pack` содержит только `dist/` и README.
- `npm publish --dry-run` проходит.
