---
type: feature
status: closed
---

# ISSUE-0029 — CI без установленной 1С: снимок platform-methods в test/fixtures

`npm run build` требует сгенерированный `src/checker/platform-methods-data.ts`
(из `shcntx_ru.hbk` установленной платформы, ISSUE-0027). В GitHub Actions
платформы нет — поэтому в репозитории лежит **снимок** данных
`test/fixtures/platform-methods-data.ts` (генерируется локально:
`npm run platform:methods && cp src/checker/platform-methods-data.ts test/fixtures/`),
и CI копирует его в `src/checker/` перед сборкой. Основной файл
`src/checker/platform-methods-data.ts` по-прежнему не в git.
