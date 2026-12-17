// Dev harness: pipe a prompt straight into the Opensky bar's text box over the
// Electron DevTools protocol, bypassing desktop keyboard routes (blocked on KWin
// for XWayland windows). Launch the app with the debug port first:
//   node scripts/start.js . --remote-debugging-port=9222
// then:  node scripts/harness-ask.mjs "drag the dolphin window to the left"
// The port binds to loopback only; CDP_PORT overrides it.
const text = process.argv[2];
if (!text) {
  console.error("usage: ask.mjs <prompt>");
  process.exit(2);
}
const port = process.env.CDP_PORT || 9222;
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const bar = targets.find(
  (t) => t.type === "page" && t.url.endsWith("bar.html"),
);
if (!bar) {
  console.error(
    "bar page not found among",
    targets.map((t) => t.url),
  );
  process.exit(1);
}
const ws = new WebSocket(bar.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});
let seq = 0;
const pending = new Map();
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
};
const send = (method, params) =>
  new Promise((resolve) => {
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
const expression = `(() => {
  const input = document.getElementById("prompt");
  if (!input) return "no #prompt input";
  input.value = ${JSON.stringify(text)};
  input.dispatchEvent(new Event("input", { bubbles: true }));
  document.getElementById("command").requestSubmit();
  return "submitted";
})()`;
const reply = await Promise.race([
  send("Runtime.evaluate", { expression, returnByValue: true }),
  new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 5000)),
]);
console.log(reply.result?.result?.value ?? JSON.stringify(reply));
ws.close();
