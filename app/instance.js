const { LOGIN_FLAG } = require("./login");

/** Decode a second launch into the action the running instance should take. */
function secondInstanceAction(argv, data, waylandOnly) {
  if (argv.includes("--stop")) return "stop";
  if (Boolean(data?.waylandOnly) !== waylandOnly) return null;
  if (argv.includes("--toggle")) return "toggle";
  if (argv.includes(LOGIN_FLAG)) return null;
  return "show";
}
module.exports = { secondInstanceAction };
