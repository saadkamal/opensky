const test = require("node:test");
const assert = require("node:assert/strict");
const { content, message, args, environment } = require("../app/claude");

const result = (more) =>
  JSON.stringify({ type: "result", uuid: "u1", is_error: false, ...more });

test("steps become one desktop call, and a reply stays text", () => {
  const steps = [{ action: "click", x: 1, y: 2, effect: "none" }];
  const call = message(result({ structured_output: { steps, reply: "no" } }));
  assert.deepEqual(JSON.parse(call.tool_calls[0].function.arguments), {
    steps,
  });
  assert.equal(
    message(result({ structured_output: { reply: "Done" } })).content,
    "Done",
  );
});

test("failures say what to do without quoting the program", () => {
  assert.throws(() => message(""), /without an answer/);
  assert.throws(
    () => message(result({ is_error: true, result: "Please log in" })),
    /claude auth login/,
  );
});

test("Claude Code gets no tools, settings or keys", () => {
  const list = args({ model: "m", system: "s" });
  assert.equal(list[list.indexOf("--tools") + 1], "");
  assert.equal(list[list.indexOf("--setting-sources") + 1], "");
  for (const flag of ["--safe-mode", "--strict-mcp-config"])
    assert(list.includes(flag));
  assert.deepEqual(
    environment({ PATH: "p", ANTHROPIC_API_KEY: "k", CLAUDECODE: "1" }),
    { PATH: "p" },
  );
});

test("earlier turns and the picture are sent", () => {
  const blocks = content([
    { role: "system", content: "rules" },
    {
      role: "user",
      content: [
        { type: "text", text: "open it" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
      ],
    },
    { role: "tool", content: "Executed" },
  ]);
  assert.deepEqual(
    blocks.map((b) => b.type),
    ["text", "image", "text"],
  );
});
