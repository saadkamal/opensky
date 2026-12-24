const { lookup } = require("node:dns/promises");
const { request } = require("node:http");
const { isIPv4 } = require("node:net");
const { Readable } = require("node:stream");
const {
  isPrivateHost,
  parseGateway,
  normalizeBaseUrl,
} = require("./gateway-url");

const refused = "Use HTTPS or a server with one private IPv4 address.";

async function resolvePrivate(hostname, resolve) {
  const records = await resolve(hostname, { all: true }).catch(() => []);
  const addresses = new Set(records.map((record) => record.address));
  const [ip] = addresses;
  if (addresses.size !== 1 || !isIPv4(ip) || !isPrivateHost(ip))
    throw Error(refused);
  return ip;
}

// Only setup may establish a new binding. The renderer never supplies an IP.
async function confirmPrivate(address, previous, confirm, resolve = lookup) {
  const { root, needsPin } = parseGateway(address);
  if (!needsPin) return null;
  const { hostname } = new URL(root);
  const ip = await resolvePrivate(hostname, resolve);
  if (previous?.root === root && previous.ip === ip) return previous;
  if (!(await confirm(root, ip))) throw Error("Connection cancelled.");
  return { root, ip };
}

// Connect directly to the checked IP. Keep the original Host for virtual
// hosting. No proxy, second lookup, connection reuse or redirect following.
function privateRequest(pin, resolve = lookup, send = request) {
  const { root, ip } = pin;
  if (!parseGateway(root).needsPin || normalizeBaseUrl(root, pin) !== root)
    throw Error(refused);
  return async (url, options) => {
    if (url !== root + "/models" && url !== root + "/chat/completions")
      throw Error(refused);
    const target = new URL(url);
    const { host, hostname } = target;
    const { signal, method, headers, body } = options;
    signal?.throwIfAborted();
    if ((await resolvePrivate(hostname, resolve)) !== ip)
      throw Error("The server address changed. Connect again in setup.");
    signal?.throwIfAborted();
    target.hostname = ip;
    return new Promise((accept, reject) => {
      const req = send(target, {
        agent: false,
        signal,
        method,
        headers: { ...headers, Host: host },
      });
      req.on("error", reject);
      req.once("response", (res) => {
        const status = res.statusCode;
        if (status >= 300 && status < 400) {
          res.destroy();
          reject(Error("The server redirected the request."));
          return;
        }
        if (status < 200 || status > 599) {
          res.destroy();
          reject(Error("Invalid HTTP response."));
          return;
        }
        const ok = status < 300 && status !== 204 && status !== 205;
        if (!ok) res.destroy();
        accept(
          new Response(ok ? Readable.toWeb(res) : null, {
            status,
            headers: { "content-type": res.headers["content-type"] || "" },
          }),
        );
      });
      req.end(body);
    });
  };
}

module.exports = { confirmPrivate, privateRequest };
