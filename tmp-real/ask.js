// Which app and window have the keyboard, asked in two ways. Prints codes, roles and times only,
// never a title or a text. Run it in the repo (needs its koffi and app/controls/front.js).
const path = require("node:path"), repo = path.resolve(process.argv[2] || ".");
const koffi = require(path.join(repo, "node_modules/koffi"));
const lib = koffi.load("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices");
const f = (s) => lib.func(s);
const trusted = f("bool AXIsProcessTrusted()"), system = f("void *AXUIElementCreateSystemWide()"), application = f("void *AXUIElementCreateApplication(int)");
const get = f("int AXUIElementCopyAttributeValue(void *, void *, _Out_ void **)"), pidOf = f("int AXUIElementGetPid(void *, _Out_ int *)"), limit = f("int AXUIElementSetMessagingTimeout(void *, float)");
const str = f("void *CFStringCreateWithCString(void *, const char *, uint32_t)"), len = f("long CFStringGetLength(void *)"), out = f("bool CFStringGetCString(void *, void *, long, uint32_t)"), type = f("unsigned long CFGetTypeID(void *)"), stringType = f("unsigned long CFStringGetTypeID()")(), boolType = f("unsigned long CFBooleanGetTypeID()")(), bool = f("bool CFBooleanGetValue(void *)");
const key = (s) => str(null, s, 0x08000100);
const text = (r) => { if (!r || type(r) !== stringType) return null; const b = Buffer.alloc(200); out(r, b, 200, 0x08000100); return b.toString("utf8", 0, b.indexOf(0)); };
const read = (el, name) => { const o = [null], t = performance.now(), code = get(el, key(name), o); return { code, ms: Math.round(performance.now() - t), ref: code ? null : o[0] }; };
const pid = (el) => { const o = [0]; return el && !pidOf(el, o) ? o[0] : 0; };
const role = (el) => (el ? text(read(el, "AXRole").ref) : null);
const { frontApp } = require(path.join(repo, "app/controls/front.js"));
const once = (longer) => {
  const front = frontApp?.();
  const desk = system(); if (longer) limit(desk, longer);
  const a = read(desk, "AXFocusedApplication"), e = read(desk, "AXFocusedUIElement");
  const app = front && application(front.pid); if (app) limit(app, longer || 0.04);
  const w = app ? read(app, "AXFocusedWindow") : {}, u = app ? read(app, "AXFocusedUIElement") : {}, fm = app ? read(app, "AXFrontmost") : {};
  return { front: front?.id, system: { app: a.code, ms: a.ms, same: a.ref ? pid(a.ref) === front?.pid : null, box: e.code, boxRole: role(e.ref) }, own: { frontmost: fm.code === 0 ? bool(fm.ref) : fm.code, window: w.code, ms: w.ms, role: role(w.ref), box: u.code, boxMs: u.ms, boxRole: role(u.ref) } };
};
module.exports = { once, trusted };
if (require.main === module) { console.log("trusted", trusted()); for (let i = 0; i < +(process.argv[3] || 3); i++) { console.log(JSON.stringify(once())); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300); } }
