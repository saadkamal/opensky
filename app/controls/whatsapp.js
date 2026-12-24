const { createHash } = require("node:crypto");
const digest = (text) => createHash("sha256").update(text).digest("hex");

// Only a complete direct instruction can cover one draft. Never infer consent
// from a previous turn, a screen, a model response or a workflow.
function explicitMessage(input) {
  if (
    typeof input !== "string" ||
    input.length > 720 ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u.test(input)
  )
    return;
  const text = input.trim().replace(/^please /i, "");
  const match =
    /^send "(?<body>[^"]+)" to (?<name>.+?) on whats ?app[.!]?$/i.exec(text) ||
    /^send (?:a )?whats ?app (?:message|msg) to (?<name>.+?) saying (?<message>.+)$/i.exec(
      text,
    ) ||
    /^(?:whats ?app|व्हाट्सएप) (?:par|pe|पर|पे) (?<name>.+?) (?:ko|को) (?:message |msg |मैसेज )?(?<message>.+?) (?:bhejo|bhej do|send karo|send kar do|भेजो|भेज दो)[.!।]?$/iu.exec(
      text,
    ) ||
    /^(?<name>.+?) (?:ko|को) (?:whats ?app|व्हाट्सएप) (?:par|pe|पर|पे) (?<message>.+?) (?:bhejo|bhej do|send karo|भेजो|भेज दो)[.!।]?$/iu.exec(
      text,
    ) ||
    /^(?:whats ?app|व्हाट्सएप) (?:par|pe|पर|पे) (?<name>.+?) (?:ko|को) (?:message|msg|मैसेज) (?:bhejo|bhej do|send karo|भेजो|भेज दो)[:,]? (?<message>.+)$/iu.exec(
      text,
    );
  if (!match) return;
  const { name, body, message } = match.groups;
  // One unambiguous name. Quoted text is literal. Without quotes, decline
  // words which could instead be a correction or an instruction to hold.
  if (
    name.length > 70 ||
    !/^[\p{L}][\p{L}\p{M}]*(?: [\p{L}][\p{L}\p{M}]*){0,3}$/u.test(name) ||
    /(?:^| )(?:or|and|aur|ya|और|या|ko|को|them|him|her|ise|isko|sabko|group|everyone|all|me|this|that|mat|nahi|not)(?: |$)/i.test(
      name,
    )
  )
    return;
  const literal = body ?? /^"([^"]+)"$/.exec(message)?.[1];
  const draft = literal ?? message;
  if (!draft || draft.length > 512 || draft !== draft.trim()) return;
  if (
    !literal &&
    (/["“”?!]/.test(draft) ||
      /(?:^|[ .,])(?:mat|nahi|nahin|na|nhi|मत|नहीं|no|not|never|don['’]?t|stop|wait|cancel|draft|instead|then|aur|phir|और|फिर|if|agar|kal bhejna|send|bhejo|bhej|भेजो|भेज|karo)(?:[ .,]|$)/i.test(
        draft,
      ) ||
      /^(?:message|msg|मैसेज|it|this|that|ye|ise|isko|वो|ये)$/i.test(draft))
  )
    return;
  return {
    recipient: digest(name.toLowerCase()),
    draft: digest(draft),
    expires: performance.now() + 120000,
  };
}

function inWhatsApp(app) {
  return /^whatsapp\.exe$/i.test(app?.id);
}

function drafted(intent, app, focus, text) {
  if (!intent || digest(text) !== intent.draft) return;
  if (
    !inWhatsApp(app) ||
    !focus?.field?.id ||
    !focus.window ||
    focus.clicks == null ||
    focus.strokes == null
  )
    return;
  const { window, field, clicks, strokes } = focus;
  intent.target = { window, field: field.id, clicks, strokes };
}

// The caller consumes the grant before trying this. The final check runs
// again after screen validation, immediately before dispatching Enter.
function verifyMessage(intent, guard, step, seen) {
  if (
    !intent?.target ||
    step.action !== "press" ||
    step.text !== "enter" ||
    step.effect !== "send"
  )
    return;
  const {
    target: { window, field, clicks, strokes },
    recipient,
    draft,
    expires,
  } = intent;
  const { signal } = guard;
  if (seen?.window !== window || seen.field?.id !== field) return;
  const current = () => {
    const hands = guard.hands();
    return (
      !signal.aborted &&
      performance.now() < expires &&
      guard.reviewMode() === "matters" &&
      !guard.concurrent &&
      !guard.strayed &&
      !guard.unverified &&
      !guard.unplaced &&
      inWhatsApp(guard.front()) &&
      hands.clicks === clicks &&
      hands.strokes === strokes
    );
  };
  return async () =>
    current() &&
    (await guard.access.run("whatsapp", {
      window,
      field,
      recipient,
      draft,
    })) === true &&
    current();
}
module.exports = { explicitMessage, drafted, verifyMessage };
