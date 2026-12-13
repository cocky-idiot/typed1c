---
type: feature
status: open
---

# ISSUE-0007 — CI: сборка, тесты и .vsix в GitHub Actions

Из `drafts/review.md` (сопровождаемость).

## Проблема

`.github/workflows` отсутствует: `tsc` и тесты не гоняются автоматически,
регрессии попадают в `main` незаметно. Упаковка `.vsix` тоже не проверяется.

## Решение

Workflow `.github/workflows/ci.yml`:

- `node --version` ≥ 20;
- `npm ci && npm run build && npm test`;
- сборка расширения (`vsce package`) — хотя бы как проверка, что упаковка не ломается.

## Критерии приёмки

- PR не проходит без зелёного CI.
- Сборка `.vsix` воспроизводится в CI.
