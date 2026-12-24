const fs = require("node:fs");
const { win32: path } = require("node:path");
const { spoken } = require("./commands");
const { isFile, launchFile } = require("./windows-apps");

// Only the bar and a final on-device transcript can supply these words.
// Do not include installed software in the model's prompt or tool schema.
function requestedApp(input, language = "auto") {
  if (input.length > 130 || /[\r\n]/.test(input)) return;
  const text = spoken(input);
  const request =
    /^open (?:up )?(?:(?:my|the) )?(.+?)(?: app)?$/.exec(text) ||
    (["hi", "auto"].includes(language) &&
      /^(.+?) (?:kholo|khol do|open karo|खोलो|खोल दो|ओपन करो)$/.exec(text));
  if (!request) return;
  const name = request[1];
  if (
    /^[a-z0-9][a-z0-9 +\-]{0,63}$/.test(name) &&
    !/(?:^| )(?:-|(?:and|then|aur|phir|mat|do not)(?: |$)|folder$|uninstall|remove|setup|update|install|delete|reset|repair)/.test(
      name,
    )
  )
    return name;
}

function localPath(file) {
  return (
    typeof file === "string" &&
    /^[a-z]:\\/i.test(file) &&
    !/[/:]/.test(file.slice(2)) &&
    path.normalize(file) === file
  );
}

function executable(file, env) {
  if (!localPath(file) || !/\.exe$/i.test(file)) return false;
  if (
    /^(?:unins|uninstall|setup|install|update|repair|remove|cmd\.|pwsh\.|powershell|wscript|cscript|mshta|rundll32)/i.test(
      path.basename(file),
    )
  )
    return false;
  const roots = [env.ProgramFiles, env.ProgramW6432, env["ProgramFiles(x86)"]];
  if (localPath(env.LOCALAPPDATA))
    roots.push(path.join(env.LOCALAPPDATA, "Programs"));
  return roots.some(
    (root) =>
      localPath(root) &&
      file.toLowerCase().startsWith(root.toLowerCase() + "\\"),
  );
}

function unavailable() {
  throw Error("Could not verify one safe Start Menu shortcut for this app.");
}

function findShortcut(
  input,
  language,
  readShortcut,
  {
    env = process.env,
    read = fs.readdirSync,
    real = fs.realpathSync.native,
    file = isFile,
    run,
  } = {},
) {
  const name = requestedApp(input, language);
  if (!name || !readShortcut) return;
  const pending = [env.APPDATA, env.ProgramData]
    .filter(localPath)
    .map((root) =>
      path.join(root, "Microsoft", "Windows", "Start Menu", "Programs"),
    );
  let count = 0,
    link;
  try {
    // A partial search cannot prove uniqueness. Never follow directory links.
    while (pending.length) {
      const dir = pending.pop();
      let entries;
      try {
        if (real(dir).toLowerCase() !== dir.toLowerCase()) unavailable();
        entries = read(dir, { withFileTypes: true });
      } catch (error) {
        if (error.code === "ENOENT") continue;
        throw error;
      }
      for (const entry of entries) {
        if (++count > 4096) unavailable();
        if (entry.isDirectory() && !entry.isSymbolicLink()) {
          pending.push(path.join(dir, entry.name));
        } else if (entry.name.toLowerCase() === name + ".lnk") {
          if (link || !entry.isFile() || entry.isSymbolicLink()) unavailable();
          link = path.join(dir, entry.name);
        }
      }
    }
  } catch {
    return { name, launch: unavailable };
  }
  if (!link) return;
  // Resolve just the requested link, after focus handoff. Do not execute a
  // shortcut, its arguments, its working directory or anything through PATH.
  return {
    name,
    launch() {
      let target;
      try {
        if (!file(link)) unavailable();
        const info = readShortcut(link);
        target = info.target;
        if (info.args || !executable(target, env) || !file(target))
          unavailable();
      } catch {
        unavailable();
      }
      return launchFile(target, [], name, run);
    },
  };
}

module.exports = { requestedApp, findShortcut };
