// Sway IPC and focus helpers. Input still uses wtype and wlrctl through linux.js.
function isSwayWayland(env) {
  const desktops = (env.XDG_CURRENT_DESKTOP || "").toLowerCase().split(":");
  return Boolean(
    env.WAYLAND_DISPLAY &&
    env.SWAYSOCK &&
    desktops.includes("sway") &&
    !desktops.includes("niri") &&
    !desktops.includes("gnome") &&
    !desktops.includes("hyprland") &&
    !env.HYPRLAND_INSTANCE_SIGNATURE,
  );
}

function window(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.window === id) return node;
  for (const child of [
    ...(Array.isArray(node.nodes) ? node.nodes : []),
    ...(Array.isArray(node.floating_nodes) ? node.floating_nodes : []),
  ]) {
    const match = window(child, id);
    if (match) return match;
  }
  return null;
}

function x11WindowId(handle) {
  if (!Buffer.isBuffer(handle) || handle.length < 4) return null;
  const id =
    handle.length >= 8
      ? handle.readBigUInt64LE(0)
      : BigInt(handle.readUInt32LE(0));
  return id > 0n && id <= 0xffffffffn ? Number(id) : null;
}

function focused(node) {
  if (
    node?.focused === true &&
    Number.isSafeInteger(node.id) &&
    node.id > 0 &&
    Number.isSafeInteger(node.pid) &&
    node.pid > 0
  )
    return node;
  for (const child of [
    ...(node?.nodes || []),
    ...(node?.floating_nodes || []),
  ]) {
    const match = focused(child);
    if (match) return match;
  }
  return null;
}

function leaf(node, self) {
  if (!node || typeof node !== "object") return null;
  const children = [
    ...(Array.isArray(node.nodes) ? node.nodes : []),
    ...(Array.isArray(node.floating_nodes) ? node.floating_nodes : []),
  ];
  const ordered = [];
  if (Array.isArray(node.focus))
    for (const id of node.focus) {
      const child = children.find((item) => item?.id === id);
      if (child && !ordered.includes(child)) ordered.push(child);
    }
  for (const child of children)
    if (!ordered.includes(child)) ordered.push(child);
  for (const child of ordered) {
    const match = leaf(child, self);
    if (match) return match;
  }
  return Number.isSafeInteger(node.id) &&
    node.id > 0 &&
    Number.isSafeInteger(node.pid) &&
    node.pid > 0 &&
    node.pid !== self
    ? node
    : null;
}

function contains(node, id) {
  if (!node || typeof node !== "object") return false;
  if (node.id === id) return true;
  return [
    ...(Array.isArray(node.nodes) ? node.nodes : []),
    ...(Array.isArray(node.floating_nodes) ? node.floating_nodes : []),
  ].some((child) => contains(child, id));
}

function previous(tree, self) {
  const current = focused(tree);
  if (!current) return null;
  if (current.pid !== self) return String(current.id);
  const path = [];
  function walk(node) {
    path.push(node);
    if (node === current) return true;
    const children = [
      ...(Array.isArray(node.nodes) ? node.nodes : []),
      ...(Array.isArray(node.floating_nodes) ? node.floating_nodes : []),
    ];
    for (const child of children)
      if (child && typeof child === "object" && walk(child)) return true;
    path.pop();
    return false;
  }
  if (!walk(tree)) return null;
  for (let index = path.length - 1; index > 0; index--) {
    const parent = path[index - 1];
    const branch = path[index];
    const focus = Array.isArray(parent.focus) ? parent.focus : [];
    const currentIndex = focus.indexOf(branch.id);
    const siblings = new Map(
      [
        ...(Array.isArray(parent.nodes) ? parent.nodes : []),
        ...(Array.isArray(parent.floating_nodes) ? parent.floating_nodes : []),
      ].map((child) => [child?.id, child]),
    );
    const candidates =
      currentIndex >= 0
        ? focus.slice(currentIndex + 1)
        : focus.filter((id) => id !== branch.id);
    for (const id of candidates) {
      const child = siblings.get(id);
      if (!child) continue;
      const match = leaf(child, self);
      if (match) return String(match.id);
    }
  }
  return null;
}

function sway(env, exec) {
  let origin;
  let seat;
  async function read(request, signal) {
    signal?.throwIfAborted();
    const data = await exec(
      "swaymsg",
      ["-r", "-t", request],
      undefined,
      signal,
    );
    signal?.throwIfAborted();
    try {
      return JSON.parse(data);
    } catch {
      // A JSON parser error may include window titles.
      throw Error("Cannot read the Sway session.");
    }
  }
  async function active(signal) {
    const match = focused(await read("get_tree", signal));
    return match && match.pid !== process.pid ? String(match.id) : null;
  }
  async function selfFocused(signal) {
    const match = focused(await read("get_tree", signal));
    return Boolean(match && match.pid === process.pid);
  }
  async function sticky(handle, signal) {
    const id = x11WindowId(handle);
    if (!id) return false;
    const match = window(await read("get_tree", signal), id);
    if (!Number.isSafeInteger(match?.id) || match.id <= 0) return false;
    await exec(
      "swaymsg",
      [`[con_id=${match.id}] floating enable, sticky enable`],
      undefined,
      signal,
    );
    return true;
  }
  async function monitor(signal) {
    const outputs = await read("get_outputs", signal);
    if (!Array.isArray(outputs)) throw Error("Cannot read the Sway session.");
    const activeOutputs = outputs.filter((output) => output?.active === true);
    if (activeOutputs.length !== 1)
      throw Error("Sway control currently requires a single active output.");
    const { name, rect } = activeOutputs[0];
    if (
      typeof name !== "string" ||
      !name ||
      !rect ||
      !["x", "y", "width", "height"].every((key) =>
        Number.isFinite(rect[key]),
      ) ||
      !(rect.width > 0 && rect.height > 0)
    )
      throw Error("Cannot read the Sway display.");
    const display = {
      name,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    };
    origin = { x: display.x, y: display.y };
    return display;
  }
  async function seatName(signal) {
    if (seat) return seat;
    const seats = await read("get_seats", signal);
    const name = Array.isArray(seats)
      ? seats.find((item) => typeof item?.name === "string" && item.name)?.name
      : null;
    if (!name) throw Error("Cannot find the Sway seat.");
    return (seat = name);
  }
  async function focus(id, signal) {
    if (typeof id !== "string" || !/^[1-9]\d*$/.test(id))
      throw Error("Invalid Sway window ID.");
    if (!contains(await read("get_tree", signal), Number(id))) return false;
    await exec("swaymsg", [`[con_id=${id}] focus`], undefined, signal);
    return true;
  }
  async function release(signal) {
    const target = previous(await read("get_tree", signal), process.pid);
    if (!target) return false;
    await exec("swaymsg", [`[con_id=${target}] focus`], undefined, signal);
    return true;
  }
  async function cursor(signal) {
    const output = (await exec("wl-find-cursor", ["-p"], undefined, signal))
      .toString()
      .trim();
    const coords = output.split(/\s+/).map(Number);
    if (coords.length !== 2 || !coords.every(Number.isFinite))
      throw Error("Cannot read the Sway pointer.");
    if (!origin) {
      const display = await monitor(signal);
      origin = { x: display.x, y: display.y };
    }
    return { x: origin.x + coords[0], y: origin.y + coords[1] };
  }
  async function move({ x, y }) {
    const name = await seatName();
    await exec("swaymsg", [
      "seat",
      name,
      "cursor",
      "set",
      String(x),
      String(y),
    ]);
  }
  async function copyImage(png, signal) {
    await exec("wl-copy", ["--type", "image/png"], png, signal);
  }
  return {
    active,
    selfFocused,
    sticky,
    focus,
    release,
    cursor,
    monitor,
    move,
    copyImage,
  };
}

module.exports = { isSwayWayland, sway };
