// The Mac app that opens web addresses, as chosen in System Settings. Only macOS
// is asked. No site is contacted and nothing opens.
const path = require("node:path");

let read;
function mac() {
  const ffi = require("koffi");
  ffi.load("/System/Library/Frameworks/AppKit.framework/AppKit");
  const lib = ffi.load("/usr/lib/libobjc.A.dylib");
  const find = lib.func("void *objc_getClass(const char *)");
  const name = lib.func("void *sel_registerName(const char *)");
  const send = (result, ...args) =>
    lib.func("objc_msgSend", result, ["void *", "void *", ...args]);
  const get = send("void *");
  const make = send("void *", "const char *");
  const ask = send("void *", "void *");
  const read = send("const char *");
  const workspace = get(find("NSWorkspace"), name("sharedWorkspace"));
  return () => {
    const text = make(
      find("NSString"),
      name("stringWithUTF8String:"),
      "https:",
    );
    const url = ask(find("NSURL"), name("URLWithString:"), text);
    const app = ask(workspace, name("URLForApplicationToOpenURL:"), url);
    const file = app && get(app, name("path"));
    return file && read(file, name("UTF8String"));
  };
}

// Null means that macOS names none. The person can choose another one at any
// time, so ask each time.
function defaultBrowser() {
  try {
    read ??= mac();
    const file = read();
    return file && path.posix.isAbsolute(file) ? file : null;
  } catch {
    return null;
  }
}

async function openBrowser(file, run) {
  // The original error can contain a private path.
  const failed = Error(
    "Couldn’t open your browser. Check the default browser in System Settings.",
  );
  if (!file) throw failed;
  await run("/usr/bin/open", ["-a", file]).catch(() => {
    throw failed;
  });
}

module.exports = { defaultBrowser, openBrowser };
