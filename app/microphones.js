// Audio input devices come from Chromium. Leave out its aliases for the system
// default and communications input so people choose each physical input once.
function audioInputs(devices, fallback = (number) => "Microphone " + number) {
  const seen = new Set();
  const inputs = [];
  for (const device of Array.isArray(devices) ? devices : []) {
    if (device?.kind !== "audioinput") continue;
    const id = device.deviceId;
    if (
      typeof id !== "string" ||
      !id ||
      id === "default" ||
      id === "communications" ||
      seen.has(id)
    )
      continue;
    seen.add(id);
    const label = typeof device.label === "string" ? device.label.trim() : "";
    inputs.push({ id, label: label || fallback(inputs.length + 1) });
  }
  return inputs;
}

if (typeof module !== "undefined") module.exports = { audioInputs };
