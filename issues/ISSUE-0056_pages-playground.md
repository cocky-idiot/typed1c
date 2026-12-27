---
type: feature
status: closed
---

# ISSUE-0056 — Песочница на GitHub Pages (workflow)

## Что сделано

- `.github/workflows/pages.yml`: при push в `master`/`main` (и вручную —
  `workflow_dispatch`) собирает `dist/` и `playground/bundle.js`
  (`npm run playground:build`, данные платформы — из снимка
  `test/fixtures/platform-methods-data.ts`), загружает `playground/` как
  артефакт Pages (`actions/upload-pages-artifact@v3`) и деплоит
  (`actions/deploy-pages@v4`). Права: `pages: write`, `id-token: write`,
  concurrency `pages`.
- `README.md`: раздел «Playground» — ссылка на онлайн-версию и инструкция
  включить Pages (Settings → Pages → Source: GitHub Actions).

## Включение (один раз)

Settings → Pages → Build and deployment → Source: **GitHub Actions**.
После push в `master` — `https://<аккаунт>.github.io/typed1c/`.

Проверка локально: `npm run playground:build` → `playground/bundle.js` (2 МБ).
Итого тесты не менялись (448/448).
