// Corner shapes follow the system, as in Opensky's other windows.
if (!/Mac/.test(navigator.platform))
  document.documentElement.classList.add("win");
const place = (el, left, top, width, height) =>
  Object.assign(el.style, {
    left: left + "px",
    top: top + "px",
    width: width + "px",
    height: height + "px",
  });
function add(action) {
  const el = document.createElement("div");
  el.className = "mark " + action;
  document.body.append(el);
  return el;
}
// A box stands a little outside its target, but never off the screen.
function drawBox(el, x, y, w, h) {
  const edge = 4;
  const left = Math.max(edge, x - 10);
  const top = Math.max(edge, y - 10);
  const right = Math.min(innerWidth - edge, x + w + 10);
  const bottom = Math.min(innerHeight - edge, y + h + 10);
  place(el, left, top, Math.max(0, right - left), Math.max(0, bottom - top));
}
function drawPath(el, x, y, w, h, shape) {
  place(el, x, y, w, h);
  const node = (name) =>
    document.createElementNS("http://www.w3.org/2000/svg", name);
  const svg = node("svg");
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "100%");
  const path = node("path");
  if (shape === "circle") {
    // The ellipse circumscribes the target rectangle, including its corners.
    const rx = Math.min(
      w / Math.SQRT2 + 5,
      w / 2 + x - 4,
      innerWidth - x - w / 2 - 4,
    );
    const ry = Math.min(
      h / Math.SQRT2 + 5,
      h / 2 + y - 4,
      innerHeight - y - h / 2 - 4,
    );
    if (Math.hypot(w / (2 * rx), h / (2 * ry)) >= 1 || rx <= 0 || ry <= 0) {
      el.className = "mark box";
      return drawBox(el, x, y, w, h);
    }
    place(el, x + w / 2 - rx, y + h / 2 - ry, 2 * rx, 2 * ry);
    const arc = ["a", rx, ry, 0, 1, 0];
    path.setAttribute(
      "d",
      ["M", 0, ry, ...arc, 2 * rx, 0, ...arc, -2 * rx, 0, "Z"].join(" "),
    );
  } else {
    const left = shape === "arrow-back" || shape === "arrow-left";
    const up = shape === "arrow-back" || shape === "arrow-up";
    const dx = left ? -w : w,
      dy = up ? -h : h;
    const angle = Math.atan2(dy, dx);
    const size = Math.min(16, Math.hypot(w, h) / 3);
    const tip = [left ? 0 : w, up ? 0 : h];
    const wing = (a) => [
      tip[0] - size * Math.cos(a),
      tip[1] - size * Math.sin(a),
    ];
    path.setAttribute(
      "d",
      [
        "M",
        left ? w : 0,
        up ? h : 0,
        "L",
        ...tip,
        "M",
        ...wing(angle - 0.52),
        "L",
        ...tip,
        "L",
        ...wing(angle + 0.52),
      ].join(" "),
    );
  }
  path.setAttribute("pathLength", "1");
  svg.append(path);
  el.append(svg);
}
function drawLine(el, x, y, w, h) {
  place(el, x, y, w, h);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "100%");
  svg.innerHTML = '<line x2="100%" y2="100%"/>';
  el.append(svg);
}
// Opensky's own pointer, the peak of its logo. The tip is the exact place. It
// glides there from where it last was, and dips as it presses.
let peak;
function movePointer({ x, y, slow }) {
  const at = `translate(${(x * innerWidth) / 1000}px, ${(y * innerHeight) / 1000}px)`;
  if (!peak?.isConnected) {
    peak = document.createElement("div");
    peak.innerHTML =
      '<svg viewBox="12 20 102 80"><path d="M18 87 65 29q4-5 7 1l37 57-38-24z"/></svg>';
    peak.className = "pointer";
    document.body.append(peak);
    // The first time, it comes up from a little below.
    peak.style.transform = at + " translate(40px, 60px)";
    void peak.offsetWidth;
  }
  peak.className = slow ? "pointer slow" : "pointer";
  peak.style.transform = at;
}
function tapPointer() {
  if (!peak) return;
  peak.classList.remove("tap");
  void peak.offsetWidth;
  peak.classList.add("tap");
}
sky.on("clear", () => document.body.replaceChildren());
sky.on("mark", (s) => {
  if (s.action === "pointer") return movePointer(s);
  if (s.action === "tap") return tapPointer();
  if (s.action === "numbers") {
    document.body.replaceChildren();
    for (const [i, { x, y }] of s.points.entries()) {
      const badge = add("number");
      badge.style.left = x + "px";
      badge.style.top = y + "px";
      badge.textContent = String(i + 1);
    }
    return;
  }
  const el = add(s.action);
  const x = (s.x * innerWidth) / 1000;
  const y = (s.y * innerHeight) / 1000;
  if (s.action === "label") {
    place(el, x, y, 0, 0);
    return placeLabel(el, s);
  }
  const w = ((s.w || 0) * innerWidth) / 1000;
  const h = ((s.h || 0) * innerHeight) / 1000;
  if (s.shape) {
    el.className = "mark line";
    drawPath(el, x, y, w, h, s.shape);
  } else if (s.action === "line") drawLine(el, x, y, w, h);
  else drawBox(el, x, y, w, h);
  if (s.text) placeCaption(el, s.text);
});
