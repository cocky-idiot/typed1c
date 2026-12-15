---
type: feature
status: closed
---

# ISSUE-0027 — Платформенные методы генерируются из установленной 1С (а не лежат в репо)

## Проблема

`src/checker/platform-methods-data.ts` (76 КБ, сгенерирован из `shcntx_ru.hbk`)
лежит в репозитории. Нужно: после клонирования на машине с установленной 1С
файл генерируется сам из **установленной** платформы; в репо его нет.

## Решение

1. Файл убран из git и добавлен в `.gitignore`.
2. `scripts/gen-platform-methods.mjs`:
   - `--auto` (для `prebuild`): генерирует, если файла нет или `shcntx_ru.hbk`
     новее; если платформы нет, а файл есть — ок; если нет ни того, ни другого —
     `exit 1` с понятным сообщением;
   - выбирает **самую новую** версию платформы (не первую попавшуюся);
   - `TYPED1C_HBK` (env) / аргумент — явный путь.
3. `package.json`: `"prebuild": "node scripts/gen-platform-methods.mjs --auto"`.
4. Тесты (`test/platform-methods.test.ts`, `test/platform-param-types.test.ts`):
   при отсутствии данных **падают** с сообщением «выполните npm run platform:methods».
5. README: установка — `npm install && npm run build` (авто-генерация).

## Закрыто

Сделано: файл убран из git (.gitignore), `prebuild` запускает генератор
(`--auto`), выбирается самая новая версия платформы, `TYPED1C_HBK`/аргумент,
тесты падают с сообщением о генерации, README обновлён.
