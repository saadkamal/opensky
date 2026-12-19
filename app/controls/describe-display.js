// Keep the explicit, read-only request separate from commands that use input.
function describesSecondDisplay(input) {
  const text = input
    .normalize("NFKC")
    .trim()
    .replace(/[.!?。！？]+$/u, "")
    .trim();
  return (
    /^(?:please\s+)?(?:describe|show me|tell me)\s+(?:what(?:\s+is|'s)\s+(?:on\s+)?|the\s+)?(?:the\s+)?(?:second|secondary)\s+(?:monitor|screen|display)$/iu.test(
      text,
    ) ||
    /^(?:请|帮我)?(?:描述|看看|告诉我)\s*(?:第二\s*[块塊个個台]?\s*(?:显示器|顯示器|屏幕|螢幕|屏)|副屏)(?:上(?:有什么|有什麼|的内容|的內容)?)?$/u.test(
      text,
    )
  );
}

function secondaryCapture(screen) {
  const stamp = (d) =>
    JSON.stringify([d.id, d.bounds, d.scaleFactor, d.rotation]);
  const list = screen.getAllDisplays();
  const id = screen.getPrimaryDisplay().id;
  const second = list.filter((d) => d.id !== id);
  if (
    list.length !== 2 ||
    second.length !== 1 ||
    [-1, -10].includes(second[0].id)
  )
    throw Error("A single secondary display could not be identified.");
  const secondary = second[0];
  const expected = stamp(secondary);
  const check = () => {
    const displays = screen.getAllDisplays();
    if (
      screen.getPrimaryDisplay().id !== id ||
      displays.length !== 2 ||
      displays.filter((d) => stamp(d) === expected).length !== 1
    )
      throw Error("Display changed. Ask again.");
  };
  return {
    check,
    source(sources) {
      check();
      const matching = sources.filter(
        (s) => s.display_id === String(secondary.id),
      );
      return matching.length === 1 ? matching[0] : null;
    },
  };
}

module.exports = { describesSecondDisplay, secondaryCapture };
