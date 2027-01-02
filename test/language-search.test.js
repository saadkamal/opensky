const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");

function picker() {
  const source = readFileSync(require.resolve("../app/settings"), "utf8");
  const [find, list] = runInNewContext(source + "\npages.language()", {
    prefs: {
      hears: "here",
      languages: [
        { id: "ga", label: "Irish", native: "Gaeilge", whisper: false },
        { id: "fr", label: "French", native: "français", whisper: true },
      ],
    },
    h: () => ({
      value: "",
      replaceChildren(rows) {
        this.rows = rows;
      },
    }),
    choices: (_, rows) => rows,
    tip: () => [],
    tr: (text) => text,
    window: new EventTarget(),
    panel: new EventTarget(),
    $: () => ({}),
    sky: { invoke: () => new Promise(() => {}) },
    fail: assert.fail,
  });

  return (query) => {
    find.value = query;
    find.oninput();
    return list.rows;
  };
}

test("a typing-only language stays searchable by its English name", () => {
  const search = picker();
  for (const query of ["Gaeilge", "ga", " Irish ", "Typing only"]) {
    const rows = search(query);
    assert.equal(rows.length, 1, query);
    assert.equal(rows[0].value, "ga");
    assert.equal(rows[0].title, "Gaeilge");
    assert.equal(rows[0].detail, "Typing only");
  }
});

test("a decomposed accent matches the same language name", () => {
  const search = picker();
  const rows = search("FRANÇAIS".normalize("NFD"));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].value, "fr");
  assert.equal(rows[0].title, "français");
  assert.equal(rows[0].detail, "French");
});
