import test from "node:test";
import assert from "node:assert/strict";
import { TEXT } from "../src/lib/i18n.ts";
import { copyToClipboard } from "../src/lib/tauri.ts";

test("the Spanish and English dictionaries have the same nonempty entries", () => {
  assert.deepEqual(Object.keys(TEXT.es).sort(), Object.keys(TEXT.en).sort());
  for (const language of ["es", "en"]) {
    for (const [key, value] of Object.entries(TEXT[language])) {
      assert.ok(value.trim(), language + "." + key);
    }
  }
});

test("rapid clipboard clicks cannot overlap and a rejected write releases the lock", async (t) => {
  const writes = [];
  let reject;
  const clipboard = {
    writeText(text) {
      writes.push(text);
      if (writes.length === 1) return new Promise((_, fail) => { reject = fail; });
      return Promise.resolve();
    },
  };
  const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
  t.after(() => {
    if (previous) Object.defineProperty(navigator, "clipboard", previous);
    else delete navigator.clipboard;
  });
  const pending = copyToClipboard("first");
  await Promise.all(Array.from({ length: 20 }, () => copyToClipboard("duplicate")));
  reject(new Error("denied"));
  assert.equal(await pending, false);
  assert.equal(await copyToClipboard("retry"), true);
  assert.deepEqual(writes, ["first", "retry"]);
});
