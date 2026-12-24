const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeBaseUrl } = require("../app/gateway-url");
const { inspectServer } = require("../app/connections");
const { saveConfig, readKey } = require("../app/providers");

const root = "http://llm.example:8000/v1";
const ip = "10.1.2.3";
const pin = { root, ip };

test("a confirmed private server keeps its normalized root and key", () => {
  assert.throws(() => normalizeBaseUrl(root), /https/);
  assert.equal(normalizeBaseUrl(root + "/chat/completions", pin), root);
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(text),
    decryptString: (bytes) => bytes.toString(),
  };
  const prefs = {
    provider: "custom",
    baseUrl: root,
    model: "vision",
    preferences: "",
    key: "synthetic",
  };
  const saved = saveConfig({}, prefs, storage, {}, pin);
  assert.equal(readKey("custom", saved, storage, {}), "synthetic");
  const moved = { ...pin, ip: "10.1.2.4" };
  assert.equal(
    readKey("custom", { ...saved, privateHttp: moved }, storage, {}),
    "",
  );
  const changed = saveConfig(saved, { ...prefs, key: "" }, storage, {}, moved);
  assert.equal(changed.customSecret, undefined);
  assert.equal(changed.privateHttp.ip, moved.ip);
  assert.throws(() => saveConfig({}, prefs, storage, {}), /https/);
});

const { EventEmitter } = require("node:events");
const { Readable } = require("node:stream");
const { confirmPrivate, privateRequest } = require("../app/private-http");
const resolve =
  (...ips) =>
  async () =>
    ips.map((address) => ({ address }));

test("confirmation is required before inspection and scoped to the root and IP", async () => {
  const refuse = async () => false;
  await assert.rejects(
    confirmPrivate(root, null, refuse, resolve(ip)),
    /cancelled/,
  );
  const approved = await confirmPrivate(
    root,
    null,
    async (url, address) => {
      assert.equal(url, root);
      assert.equal(address, ip);
      return true;
    },
    resolve(ip),
  );
  assert.deepEqual(approved, pin);
  assert.equal(
    await confirmPrivate(root, approved, refuse, resolve(ip)),
    approved,
  );
  await assert.rejects(
    confirmPrivate(root, approved, refuse, resolve("10.0.0.5")),
    /cancelled/,
  );
  for (const url of [
    root + "/team",
    root.replace("8000", "8001"),
    root.replace("llm", "other"),
  ]) {
    assert.throws(() => normalizeBaseUrl(url, approved), /https/);
  }
  await assert.rejects(inspectServer(root, "synthetic", assert.fail), /https/);
  for (const url of [
    "http://localhost",
    "http://studio.local",
    "http://10.0.0.1",
    "https://llm.example",
  ]) {
    assert.equal(
      await confirmPrivate(url, null, assert.fail, assert.fail),
      null,
    );
  }
});

test("ambiguous or non-private answers never reach confirmation or transport", async () => {
  for (const ips of [
    [],
    [ip, "10.0.0.5"],
    [ip, "203.0.113.5"],
    ["127.0.0.1"],
    ["169.254.169.254"],
    ["100.64.0.1"],
    ["::ffff:10.1.2.3"],
    ["203.0.113.5"],
  ]) {
    await assert.rejects(
      confirmPrivate(root, null, assert.fail, resolve(...ips)),
      /IPv4/,
    );
    const send = privateRequest(pin, resolve(...ips), assert.fail);
    await assert.rejects(send(root + "/models", {}), /IPv4/);
  }
  await assert.rejects(
    confirmPrivate("http://203.0.113.5", null, assert.fail, assert.fail),
    /https/,
  );
});

test("each request rechecks DNS, connects by IP and preserves Host", async () => {
  let lookups = 0;
  let sent = 0;
  const send = privateRequest(
    pin,
    async (host, options) => {
      assert.equal(host, "llm.example");
      assert.equal(options.all, true);
      return [{ address: ++lookups === 1 ? ip : "10.1.2.4" }];
    },
    (url, options) => {
      sent++;
      assert.equal(url.href, "http://10.1.2.3:8000/v1/models");
      assert.equal(options.headers.Host, "llm.example:8000");
      assert.equal(options.agent, false);
      const req = new EventEmitter();
      req.end = () =>
        req.emit(
          "response",
          Object.assign(Readable.from([Buffer.from("{}")]), {
            statusCode: 200,
            headers: {},
          }),
        );
      return req;
    },
  );
  assert.deepEqual(await (await send(root + "/models", {})).json(), {});
  await assert.rejects(send(root + "/chat/completions", {}), /changed/);
  await assert.rejects(send(root + "/unrelated", {}), /IPv4/);
  assert.equal(sent, 1);
  assert.equal(lookups, 2);
});

test("cancellation during DNS and redirects cannot send another request", async () => {
  const controller = new AbortController();
  const cancel = privateRequest(
    pin,
    async () => {
      controller.abort();
      return [{ address: ip }];
    },
    assert.fail,
  );
  await assert.rejects(
    cancel(root + "/models", { signal: controller.signal }),
    { name: "AbortError" },
  );
  let sent = 0;
  const redirect = privateRequest(pin, resolve(ip), () => {
    sent++;
    const req = new EventEmitter();
    req.end = () => req.emit("response", { statusCode: 307, destroy() {} });
    return req;
  });
  await assert.rejects(redirect(root + "/chat/completions", {}), /redirect/);
  assert.equal(sent, 1);
});
