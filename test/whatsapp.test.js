const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { Guard } = require("../app/controls/guard");
const { explicitMessage } = require("../app/controls/whatsapp");
const digest = (s) => createHash("sha256").update(s).digest("hex");
const input = 'WhatsApp par Ravi ko "Kal milte hain" bhejo';
const send = { action: "press", text: "enter", effect: "send" };
const check = async () => {};

test("a single, direct WhatsApp instruction retains only exact local comparisons", () => {
  for (const [text, name, draft] of [
    [input, "ravi", "Kal milte hain"],
    ["Ravi ko Whats App pe hi bhej do", "ravi", "hi"],
    ["WhatsApp par Ravi ko message bhejo hello", "ravi", "hello"],
    ["व्हाट्सएप पर रवि को नमस्ते भेजो।", "रवि", "नमस्ते"],
    ['Send "Hi!" to Ravi Kumar on WhatsApp.', "ravi kumar", "Hi!"],
    ["Send a WhatsApp message to Ravi saying Hi there", "ravi", "Hi there"],
  ]) {
    const intent = explicitMessage(text);
    assert.equal(intent?.recipient, digest(name), text);
    assert.equal(intent?.draft, digest(draft), text);
    assert.ok(intent.expires > performance.now());
  }
});

test("drafts, ambiguous names, revocations and indirect commands do not authorize sending", () => {
  for (const text of [
    "draft a WhatsApp message to Ravi saying hello",
    'Send "hello" to Ravi and Sam on WhatsApp',
    'Send "hello" to Ravi on WhatsApp later',
    'Send "hello" to him on WhatsApp',
    "WhatsApp par Ravi ko message bhejo",
    "WhatsApp par Ravi ko hi mat bhejo",
    "WhatsApp par Ravi aur Ankit ko hi bhejo",
    "WhatsApp par Ravi ko draft bhejo",
    "WhatsApp par Ravi ko wait bhejo",
    "WhatsApp par Ravi ko hi\u200b bhejo",
    "WhatsApp par Ravi ko hi\nthere bhejo",
    "WhatsApp par Ravi ko hi bhejo aur Sam ko bye bhejo",
    "If approved, " + input,
    "yes send it",
    "send the reply",
    "Ravi",
    "Send it on WhatsApp",
  ])
    assert.equal(explicitMessage(text), undefined, text);
});

function fixture() {
  const data = {
    asks: [],
    checks: [],
    mode: "matters",
    app: "WhatsApp.exe",
    clicks: 4,
    strokes: 5,
    matches: true,
    window: "a".repeat(64),
    field: "b".repeat(64),
  };
  const bounds = { x: 0, y: 0, width: 600, height: 600 };
  const guard = new Guard({
    bounds: () => bounds,
    front: () => ({ id: data.app }),
    read: async () => "frame",
    delay: check,
    reviewMode: () => data.mode,
    patchMatches: () => true,
    clicks: () => data.clicks,
    strokes: () => data.strokes,
    approve: async (q) => {
      data.asks.push(q.kind);
      return true;
    },
    access: {
      close() {},
      focus: async () => ({
        window: data.window,
        frame: bounds,
        field: { ...bounds, id: data.field },
      }),
      run: async (method, target) => {
        if (method === "snapshot") return { window: data.window, controls: [] };
        if (method === "whatsapp") {
          data.checks.push(target);
          return data.matches;
        }
      },
    },
  });
  data.type = async (text = "Kal milte hain") => {
    guard.observation = null;
    await guard.before({ action: "type", text, effect: "none" }, check);
    guard.wrote(text);
    guard.observation = null;
  };
  data.guard = guard;
  guard.beginMessage(input);
  return data;
}
test("contact search does not spend permission, and a verified draft only covers one Enter", async () => {
  const d = fixture();
  await d.type("Ravi");
  await d.type();
  const before = await d.guard.before(send, check);
  assert.deepEqual(d.asks, []);
  assert.deepEqual(d.checks, [
    {
      window: d.window,
      field: d.field,
      recipient: digest("ravi"),
      draft: digest("Kal milte hain"),
    },
  ]);
  assert.equal(await before.verifySend(), true);
  d.matches = false;
  assert.equal(await before.verifySend(), false);
  d.matches = true;
  await d.guard.before(send, check);
  assert.deepEqual(d.asks, ["send"]);
});
test("workflow, ambiguous, stale, edited or unverified messages still ask", async () => {
  for (const change of [
    (d) => d.guard.reset(),
    (d) => d.guard.moved(),
    (d) => (d.mode = "all"),
    (d) => (d.app = "Slack.exe"),
    (d) => (d.guard.message.expires = 0),
    (d) => (d.matches = false),
    (d) => (d.matches = null),
    (d) => (d.matches = "true"),
    (d) => d.clicks++,
    (d) => d.strokes++,
    (d) => (d.window = "other"),
    (d) => (d.field = "search"),
    (d) => (d.guard.concurrent = true),
    (d) => d.guard.beginMessage("yes"),
    async (d) => d.type("more words"),
  ]) {
    const d = fixture();
    await d.type();
    await change(d);
    const before = await d.guard.before(send, check);
    assert.equal(before.verifySend, undefined, String(change));
    assert.ok(d.asks.includes("send"), String(change));
  }
  for (const [step, opts, draft] of [
    [send, { requireReview: true }],
    [{ ...send, text: "ctrl+enter" }],
    [{ ...send, effect: "none" }],
    [send, {}, "Kal milte hain!"],
    [{ action: "click", x: 50, y: 50, effect: "send" }],
  ]) {
    const d = fixture();
    await d.type(draft);
    await d.guard.before(step, check, opts);
    assert.deepEqual(d.asks, ["send"]);
  }
});
test("Stop during a native check cannot carry approval into another request", async () => {
  const d = fixture();
  await d.type();
  const before = await d.guard.before(send, check);
  d.guard.reset();
  assert.equal(await before.verifySend(), false);
  assert.equal(d.checks.length, 1);
});
