---
type: feature
status: closed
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

## Закрыто

2026-12-16: `LICENSE` (MIT), `files` (dist/src, README, LICENSE, typed_bsl.md, генератор), `license`/`author`/`repository`/`homepage`/`bugs`/`keywords` в `package.json` и расширении; `npm publish --dry-run` проходит.
