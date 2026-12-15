---
type: bug
status: closed
---

# ISSUE-0020 — `strict` должен быть сильнее `compat`

## Проблема

Плагин с `typedBsl.strict: true` запускает сервер с обоими флагами
`--compat --strict`. В checker правило `compat` стояло раньше `strict`
(например, `ensureAssignable`: `if (this.compat) { warning W3000; return; }`),
поэтому в редакторе были предупреждения (`W3000`), а не ошибки (`E3000`).

## Решение

Во всех диагностических правилах, где `compat` глушил `strict`:
`if (this.compat && !this.options.strict)` → иначе `error`.

- `ensureAssignable` (W3000 → E3000);
- `reportUnknownMember` (W3033 → E3033);
- ISSUE-0016: W3102/W3103/W3104/W3105/W3106 → E3014/E3015/E3016/E3017/E3018;
- `Не X` — `ensureAssignable` при `!compat || strict`.

Тесты: `test/strict-over-compat.test.ts`; всего 331/331.
