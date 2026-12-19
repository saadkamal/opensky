const test = require("node:test");
const assert = require("node:assert/strict");
const { useSystemProxy } = require("../app/proxy");

const registry = (enabled, server) =>
  [
    "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
    `    ProxyEnable    REG_DWORD    ${enabled}`,
    ...(server === undefined ? [] : [`    ProxyServer    REG_SZ    ${server}`]),
    "",
  ].join("\r\n");

test("Windows manual proxy becomes standard proxy environment variables", () => {
  const env = { PATH: "synthetic" };
  const result = useSystemProxy(env, {
    platform: "win32",
    read: () => registry("0x1", "127.0.0.1:17891"),
  });
  assert.equal(result, env);
  assert.deepEqual(env, {
    PATH: "synthetic",
    HTTP_PROXY: "http://127.0.0.1:17891",
    http_proxy: "http://127.0.0.1:17891",
    HTTPS_PROXY: "http://127.0.0.1:17891",
    https_proxy: "http://127.0.0.1:17891",
    NO_PROXY: "localhost,127.0.0.1,::1",
    no_proxy: "localhost,127.0.0.1,::1",
  });
});

test("Windows per-protocol proxies are used and an existing NO_PROXY is kept", () => {
  const env = { NO_PROXY: "localhost,corp.internal" };
  useSystemProxy(env, {
    platform: "win32",
    read: () => registry("0x1", "http=127.0.0.1:8080;https=127.0.0.1:8443"),
  });
  assert.equal(env.HTTP_PROXY, "http://127.0.0.1:8080");
  assert.equal(env.HTTPS_PROXY, "http://127.0.0.1:8443");
  assert.equal(env.NO_PROXY, "localhost,corp.internal");
  assert.equal(env.no_proxy, undefined);
});

test("explicit proxy environment variables override the Windows registry", () => {
  for (const name of ["HTTP_PROXY", "https_proxy", "ALL_PROXY"]) {
    const env = { [name]: "http://explicit.example:3128" };
    let reads = 0;
    useSystemProxy(env, {
      platform: "win32",
      read: () => {
        reads++;
        return registry("0x1", "127.0.0.1:17891");
      },
    });
    assert.deepEqual(env, { [name]: "http://explicit.example:3128" });
    assert.equal(reads, 0, name);
  }
});

test("disabled, missing or invalid proxy settings do not change the environment", () => {
  for (const output of [
    registry("0x0", "127.0.0.1:17891"),
    registry("0x1"),
    registry("0x1", "ftp://proxy.example:21"),
    registry("0x1", "not a proxy"),
  ]) {
    const env = { PATH: "synthetic" };
    useSystemProxy(env, { platform: "win32", read: () => output });
    assert.deepEqual(env, { PATH: "synthetic" });
  }
});

test("other platforms and unreadable registry settings keep the environment", () => {
  let reads = 0;
  const env = {};
  const result = useSystemProxy(env, {
    platform: "linux",
    read: () => {
      reads++;
      return registry("0x1", "127.0.0.1:17891");
    },
  });
  assert.equal(result, env);
  assert.equal(reads, 0);
  assert.deepEqual(env, {});
  useSystemProxy(env, {
    platform: "win32",
    read: () => {
      throw new Error("registry unavailable");
    },
  });
  assert.deepEqual(env, {});
});
