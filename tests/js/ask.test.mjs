import assert from "node:assert/strict";
import test from "node:test";
import { readAnswer } from "../../app/views/static/earth/ask.js";

const plain = (blocks) => blocks.map(({ kind, lines }) => [kind, lines.map((line) => line.map(({ text }) => text).join(""))]);

test("an answer is read as paragraphs and lists", () => {
  assert.deepEqual(plain(readAnswer("Three storms.\nAll in the Pacific.\n\n- Ana\n- Bo\n\n3. third\n4) fourth\r\nEnd")), [
    ["p", ["Three storms.", "All in the Pacific."]], ["ul", ["Ana", "Bo"]], ["ol", ["third", "fourth"]], ["p", ["End"]]]);
  assert.equal(readAnswer("3. third")[0].start, 3);
  assert.deepEqual(readAnswer(" \n\n"), []);
});

test("bold, code and headings are marked, and nothing else is", () => {
  assert.deepEqual(readAnswer("**42** ships in `AIS`")[0].lines[0], [{ text: "42", bold: true }, { text: " ships in " }, { text: "AIS", code: true }]);
  assert.deepEqual(readAnswer("## The **answer**")[0].lines[0], [{ text: "The answer", bold: true }]);
  // From outside: HTML and links stay the text they are, and unfinished marks do too.
  for (const text of ['<img src=x onerror="alert(1)">', "[press](javascript:alert(1))", "a ** b", "2 * 3 * 4", "`", "****", "-5 °C"]) {
    assert.deepEqual(readAnswer(text), [{ kind: "p", lines: [[{ text }]] }]);
  }
});
