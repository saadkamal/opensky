const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

// A Mac that answers from memory. Each test file runs in its own process, so
// this koffi stays here. An object is a map from what somebody asks it.
let answer;
let broken = true;
const asked = [];
const classes = {
  NSString: { "stringWithUTF8String:": (text) => text },
  NSURL: { "URLWithString:": (text) => text },
  NSWorkspace: {
    sharedWorkspace: {
      "URLForApplicationToOpenURL:": (url) => {
        asked.push(url);
        return answer();
      },
    },
  },
};
const calls = {
  objc_getClass: (name) => classes[name],
  sel_registerName: (name) => name,
  objc_msgSend: (object, name, value) => {
    const result = object?.[name] ?? null;
    return typeof result === "function" ? result(value) : result;
  },
};
const koffi = require.resolve("koffi");
require.cache[koffi] = {
  id: koffi,
  filename: koffi,
  loaded: true,
  exports: {
    load() {
      if (broken) throw Error("private");
      return { func: (name) => calls[/objc_\w+|sel_\w+/.exec(name)[0]] };
    },
  },
};
const { defaultBrowser } = require("../app/default-browser");
const names = (file) => () => ({ path: { UTF8String: file } });

test("a Mac names the app for web addresses, without a site to contact", () => {
  assert.equal(defaultBrowser(), null);
  broken = false;
  // Somebody can choose another one while Opensky runs.
  for (const file of [
    "/Applications/Sample.app",
    "/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app",
    "/Users/sample/Applications/Café Web 2.0.app",
  ]) {
    answer = names(file);
    assert.equal(defaultBrowser(), file);
  }
  assert.deepEqual(asked, ["https:", "https:", "https:"]);
});

test("a missing, odd or failed answer is no browser", () => {
  for (const odd of [
    () => null,
    () => ({ path: null }),
    names(""),
    names("Sample.app"),
    names("-Sample.app"),
    () => {
      throw Error("private");
    },
  ]) {
    answer = odd;
    assert.equal(defaultBrowser(), null);
  }
});

test(
  "this Mac names an app that exists",
  { skip: process.platform !== "darwin" },
  () => {
    const file = require("node:child_process").execFileSync(
      process.execPath,
      ["-p", 'require("./app/default-browser").defaultBrowser()'],
      { encoding: "utf8", cwd: path.join(__dirname, "..") },
    );
    assert(path.isAbsolute(file.trim()), file);
    assert(require("node:fs").existsSync(file.trim()));
  },
);
