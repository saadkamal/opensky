// Long memory is an optional extra from the longmemory package on npm. It is
// ESM only, so it is imported when a caller opens it and never before. It
// needs Node.js 20 or newer:
//
//   npm install longmemory
//
// No separate service runs. A sqlite file at dbPath keeps memory between
// launches; without dbPath memory lives in RAM. Callers that never open it,
// and copies of the app built without it, behave exactly as before.

const MISSING = ["MODULE_NOT_FOUND", "ERR_MODULE_NOT_FOUND"];

function requireConsentAndOwner(options) {
  const { tenantId, userId, consent } = options;
  if (consent !== true) {
    throw new Error("Long memory needs the user's consent");
  }
  for (const [name, value] of [
    ["tenantId", tenantId],
    ["userId", userId],
  ]) {
    if (typeof value !== "string" || !value) {
      throw new TypeError(`Long memory needs a ${name}`);
    }
  }
}

async function openMemory(options = {}, load = () => import("longmemory")) {
  requireConsentAndOwner(options);
  const { tenantId, userId, dbPath } = options;
  let sdk;
  try {
    sdk = await load();
  } catch (err) {
    // An optional dependency, so a copy without it still runs.
    if (MISSING.includes(err.code)) return null;
    throw err;
  }
  const memory = dbPath
    ? await sdk.createMemory({
        store: "sqlite",
        db_path: dbPath,
        tenant_id: tenantId,
        user_id: userId,
      })
    : await sdk.createMemory();
  return {
    // Each call names the user, so one person's memory never answers another.
    async remember(text) {
      if (typeof text !== "string" || !text) {
        throw new TypeError("Long memory needs text to keep");
      }
      await memory.ingest({ user_id: userId, text });
    },
    async recall(text, mode = "strict") {
      if (typeof text !== "string" || !text) {
        throw new TypeError("Long memory needs a question to answer");
      }
      return memory.recall({ text, mode });
    },
    async close() {
      await memory.close();
    },
  };
}

module.exports = { openMemory };
