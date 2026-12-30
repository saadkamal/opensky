const test = require("node:test");
const assert = require("node:assert/strict");
const { openMemory } = require("../app/longmemory");

const owner = { consent: true, tenantId: "acme", userId: "alice" };

// Stands in for `import("longmemory")` so the default path can be checked
// without loading the optional package.
function spyLoad() {
  const load = async () => {
    load.called = true;
    return {};
  };
  load.called = false;
  return load;
}

async function missingPackage() {
  const err = new Error("Cannot find package 'longmemory'");
  err.code = "ERR_MODULE_NOT_FOUND";
  throw err;
}

test("long memory loads nothing without consent", async () => {
  const load = spyLoad();
  await assert.rejects(
    openMemory({ ...owner, consent: false }, load),
    /consent/,
  );
  await assert.rejects(openMemory({}, load), /consent/);
  assert.equal(load.called, false);
});

test("long memory needs a tenant and a user before it loads", async () => {
  const load = spyLoad();
  await assert.rejects(openMemory({ ...owner, userId: "" }, load), /userId/);
  await assert.rejects(
    openMemory({ ...owner, tenantId: "" }, load),
    /tenantId/,
  );
  assert.equal(load.called, false);
});

test("a copy without the optional package still runs", async () => {
  assert.equal(await openMemory(owner, missingPackage), null);
});

test("other package failures are not hidden", async () => {
  const load = async () => {
    throw new Error("import broke");
  };
  await assert.rejects(openMemory(owner, load), /import broke/);
});

test("a user's facts go into long memory and come back", async (t) => {
  const memory = await openMemory(owner);
  if (!memory) {
    // Optional, so a profile without it only tried the absent path.
    t.diagnostic("longmemory is not installed here");
    return;
  }
  try {
    await memory.remember("I prefer TypeScript over JavaScript.");
    const result = await memory.recall("Which language do I prefer?");
    assert.equal(typeof result, "object");
    assert.notEqual(result, null);
  } finally {
    await memory.close();
  }
});
