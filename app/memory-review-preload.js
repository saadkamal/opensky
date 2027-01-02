const { ipcRenderer } = require("electron");
const get = (id) => document.getElementById(id);
ipcRenderer.once("memoryDraft", (_, data) => {
  document.documentElement.lang = data.locale || "en";
  document.documentElement.className =
    data.platform === "darwin" ? "mac" : "win";
  for (const key of [
    "title",
    "failure",
    "details",
    "cancel",
    "allow",
    "before",
    "previous",
    "after",
  ])
    get(key).textContent = data[key] || "";
  get("failure").hidden = !data.failure;
  get("old").hidden = !data.previous;
  get("new").hidden = data.text === undefined;
  get("draft").value = data.text ?? "";
  get("cancel").onclick = () => ipcRenderer.send("memoryDecision", null);
  document.onkeydown = (event) => {
    if (event.key === "Escape") ipcRenderer.send("memoryDecision", null);
  };
  let retry = !!data.retry;
  if (retry) {
    get("allow").textContent = data.retry;
    get("old").hidden = get("new").hidden = true;
  }
  get("allow").onclick = (event) => {
    if (!event.isTrusted || get("allow").disabled) return;
    if (retry) {
      retry = false;
      get("failure").hidden = true;
      get("old").hidden = !data.previous;
      get("new").hidden = data.text === undefined;
      get("allow").textContent = data.allow;
      get("cancel").focus();
      return;
    }
    get("allow").disabled = true;
    ipcRenderer.send(
      "memoryDecision",
      data.text === undefined ? {} : { text: get("draft").value },
    );
  };
  get("cancel").focus();
});
