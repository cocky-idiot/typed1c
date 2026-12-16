---
type: feature
status: closed
---

# ISSUE-0028 — Лицензия (MIT), анонимизация и чистка перед публикацией

- `LICENSE` — MIT, Copyright (c) 2026 Tirle Golb.
- `package.json` (корень и `vscode/typed-bsl`): `license: "MIT"`, `author: "Tirle Golb"`.
- Черновики ревью (`review.deepseek.pro.md`, `docs-gemini-review.md`,
  `docs-review-v2.md`) убраны из git (перенесены в `drafts/`, он в `.gitignore`).
- Личные пути убраны: `vscode/typed-bsl/README.md` — `cd /path/to/typed1c`,
  пример обработки обезличен (`МояОбработка`).
- `issues/ISSUE-0013`: `"Склад EXAMPLE"` → `"Склад 1"`.
- История git переписана: `Author Name <user@example.com>` →
  `Tirle Golb <tirlegolb@gmail.com>` (все 119 коммитов; `refs/original`
  удалены, `gc --prune=now`). `typed1c <typed1c@localhost>` оставлено.
