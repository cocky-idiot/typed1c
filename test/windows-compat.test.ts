import { test } from "node:test";
import assert from "node:assert/strict";
import { uriToPath } from "../src/lsp/server.js";
import { compile } from "../src/compile.js";

test("uriToPath: Windows-диск file:///C:/… и кодированный c%3A", () => {
  assert.equal(uriToPath("file:///C:/Users/test/doc.tsl"), "C:/Users/test/doc.tsl");
  assert.equal(uriToPath("file:///c:/users/test/файл.tsl"), "c:/users/test/файл.tsl");
  assert.equal(uriToPath("file:///c%3A/Users/test/file.tsl"), "c:/Users/test/file.tsl");
  assert.equal(uriToPath("file:///C:/a%20b/file.tsl"), "C:/a b/file.tsl");
});

test("uriToPath: Unix-путь и правильный file:///", () => {
  assert.equal(uriToPath("file:///home/user/project/file.tsl"), "/home/user/project/file.tsl");
  assert.equal(uriToPath("file:///home/user/%D0%B4%D0%BE%D0%BA.tsl"), "/home/user/док.tsl");
});

test("uriToPath: UNC \\\\server\\share", () => {
  assert.equal(uriToPath("file://server/share/file.tsl"), "\\\\server\\share\\file.tsl");
});

test("CRLF в исходнике сохраняется в .bsl (Windows-проекты)", () => {
  const r = compile("Процедура П()\r\n\tСообщить(1);\r\nКонецПроцедуры\r\n", { file: "t.tsl", compat: true });
  assert.equal(r.hasErrors, false);
  assert.ok(r.bsl.includes("\r\n"), "должны быть CRLF");
  assert.ok(!/[^\r]\n/.test(r.bsl), "одиночных LF быть не должно");
  // LF-исходник даёт LF.
  const r2 = compile("Процедура П()\n\tСообщить(1);\nКонецПроцедуры\n", { file: "t.tsl", compat: true });
  assert.ok(!r2.bsl.includes("\r"));
});
