const { execFileSync } = require("node:child_process");
const path = require("node:path");

// Electron follows these Windows settings itself. Command-line helpers do not,
// so give them the standard proxy variables when the person has not chosen any.
const settingsKey =
  "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
const loopback = "localhost,127.0.0.1,::1";

function proxyUrl(value) {
  let text = (value || "").trim();
  if (!text) return "";
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = "http://" + text;
  try {
    const url = new URL(text);
    if (!["http:", "https:"].includes(url.protocol) || !url.hostname) return "";
    return url.href.replace(/\/$/, "");
  } catch {
    return "";
  }
}

function parseWindowsProxy(output) {
  const values = {};
  for (const line of String(output).split(/\r?\n/)) {
    const match = line.match(
      /^\s*(ProxyEnable|ProxyServer)\s+REG_\w+\s+(.+?)\s*$/,
    );
    if (match) values[match[1]] = match[2];
  }
  if (parseInt(values.ProxyEnable, 0) !== 1) return null;
  const server = values.ProxyServer || "";
  if (!server) return null;
  let generic = "";
  const protocols = {};
  for (const entry of server.split(";")) {
    const item = entry.trim();
    if (!item) continue;
    const split = item.indexOf("=");
    if (split === -1) {
      if (!generic) generic = item;
    } else {
      const name = item.slice(0, split).trim().toLowerCase();
      protocols[name] = item.slice(split + 1).trim();
    }
  }
  const http = proxyUrl(protocols.http ?? generic);
  const https = proxyUrl(protocols.https ?? generic);
  return http || https ? { http, https } : null;
}

function readWindowsProxy() {
  const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  return execFileSync(
    path.join(root, "System32", "reg.exe"),
    ["query", settingsKey],
    {
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
}

function useSystemProxy(
  env,
  { platform = process.platform, read = readWindowsProxy } = {},
) {
  if (platform !== "win32") return env;
  const names = new Set(Object.keys(env).map((name) => name.toUpperCase()));
  if (
    ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"].some((name) => names.has(name))
  )
    return env;
  let proxy;
  try {
    proxy = parseWindowsProxy(read());
  } catch {
    return env;
  }
  if (!proxy) return env;
  const set = (name, value) => {
    env[name] = value;
    env[name.toLowerCase()] = value;
  };
  if (proxy.http) set("HTTP_PROXY", proxy.http);
  if (proxy.https) set("HTTPS_PROXY", proxy.https);
  if (!names.has("NO_PROXY")) {
    env.NO_PROXY = loopback;
    env.no_proxy = loopback;
  }
  return env;
}

module.exports = { useSystemProxy };
