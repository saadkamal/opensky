const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { requestedApp, findShortcut } = require("../app/windows-shortcuts");
const { validateModel } = require("../app/commands");

function entry(name, directory = false, symlink = false) {
  return {
    name,
    isDirectory: () => directory,
    isFile: () => !directory,
    isSymbolicLink: () => symlink,
  };
}
const env = {
  APPDATA: "C:\\Roaming",
  ProgramData: "C:\\ProgramData",
  ProgramFiles: "C:\\Program Files",
  LOCALAPPDATA: "D:\\Local",
};
function lookup(input, info, changes = {}) {
  const opened = [];
  const result = findShortcut(input, "auto", () => info, {
    env,
    read(dir) {
      if (dir.startsWith(env.ProgramData)) return [];
      if (dir.endsWith("Programs"))
        return [entry("Media", true), entry("junction", true, true)];
      assert.ok(dir.endsWith("\\Media"));
      return ["VLC media player", "Firefox", "Notepad++"].map((name) =>
        entry(name + ".lnk"),
      );
    },
    real: (path) => path,
    file: () => true,
    run(file, args, options) {
      opened.push({ file, args, options });
      const child = new EventEmitter();
      child.unref = () => {};
      queueMicrotask(() => child.emit("spawn"));
      return child;
    },
    ...changes,
  });
  return { result, opened };
}
test("the user's exact Start Menu name launches only a direct installed executable", async () => {
  for (const [text, target, id] of [
    [
      "please open VLC media player!",
      "C:\\Program Files\\VideoLAN\\VLC\\vlc.exe",
      "vlc.exe",
    ],
    [
      "Firefox kholo",
      "C:\\Program Files\\Mozilla Firefox\\firefox.exe",
      "firefox.exe",
    ],
    [
      "Notepad++ खोलो",
      "D:\\Local\\Programs\\Notepad++\\notepad++.exe",
      "notepad++.exe",
    ],
  ]) {
    const { result, opened } = lookup(text, { target, args: "" });
    assert.equal(await result.launch(), id);
    assert.deepEqual(opened, [
      {
        file: target,
        args: [],
        options: { detached: true, shell: false, stdio: "ignore" },
      },
    ]);
  }
});
test("partial names, bare answers, paths and combined instructions cannot select a shortcut", () => {
  for (const text of [
    "Firefox",
    "open VLC",
    "open Firefox and type hello",
    "firefox mat kholo",
    "open Firefox --private",
    "Open C:\\Firefox",
    "open https://example.com",
    "open Firefox\nthen press enter",
    "open Uninstall Firefox",
    "open firefox.exe",
  ]) {
    assert.equal(lookup(text, {}).result, undefined, text);
  }
  assert.equal(requestedApp("Firefox kholo", "de"), undefined);
  assert.equal(requestedApp("Firefox mat kholo"), undefined);
  assert.throws(() =>
    validateModel([{ action: "open", text: "firefox", effect: "none" }]),
  );
});
test("duplicate, incomplete, redirected and unsafe shortcuts do not run or leak paths", () => {
  const target = "C:\\Program Files\\Mozilla Firefox\\firefox.exe";
  for (const [info, changes] of [
    [{ target, args: "--private" }],
    [{ target: "C:\\Program Files\\setup.exe" }],
    [{ target: "C:\\Program Files\\Firefox\\..\\firefox.exe" }],
    [{ target: "C:\\Downloads\\firefox.exe" }],
    [{ target: "C:\\Program Files\\firefox.bat" }],
    [{ target: "\\\\host\\firefox.exe" }],
    [{ target }, { read: () => [entry("Firefox.lnk")] }],
    [{ target }, { read: () => [entry("Firefox.lnk", false, true)] }],
    [{ target }, { read: () => Array(4097).fill(entry("Other")) }],
    [{ target }, { real: () => "C:\\Elsewhere" }],
    [{ target }, { file: () => false }],
    [
      { target },
      {
        read: () => {
          throw Error("C:\\private");
        },
      },
    ],
  ]) {
    const { result, opened } = lookup("Open Firefox", info, changes);
    assert.throws(
      () => result.launch(),
      /^Error: Could not verify one safe Start Menu shortcut for this app\.$/,
    );
    assert.deepEqual(opened, []);
  }
});
