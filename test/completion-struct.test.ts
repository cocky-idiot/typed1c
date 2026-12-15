import { test } from "node:test";
import assert from "node:assert/strict";
import { membersOf } from "../src/lsp/completion.js";
import * as T from "../src/types/types.js";

test("методы Структуры в подсказках — в написании 1С (Вставить, а не вставить)", () => {
  const type: T.Type = { kind: "Struct", fields: new Map() };
  const labels = membersOf(type).map((m) => m.label);
  assert.ok(labels.includes("Вставить"), labels.join(","));
  assert.ok(labels.includes("Удалить"), labels.join(","));
  assert.ok(!labels.includes("вставить"), labels.join(","));
});
