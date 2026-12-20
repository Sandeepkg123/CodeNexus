// Which shell to run, and the environment it gets.
//
// Passing { ...process.env } to the shell would let `env` print every service
// secret. The shell gets only an allowlist, and this service is
// deployed without any secrets at all, because a user's shell can read its
// parent process's environment through /proc.
import fs from "node:fs";

export const IS_WINDOWS = process.platform === "win32";

export function shellCommand() {
  if (process.env.TERMINAL_SHELL) return process.env.TERMINAL_SHELL;
  if (IS_WINDOWS) return "powershell.exe";
  return fs.existsSync("/bin/bash") || fs.existsSync("/usr/bin/bash") ? "bash" : "sh";
}

const UNIX_ALLOWLIST = ["PATH", "HOME", "LANG", "LC_ALL", "USER", "LOGNAME", "TZ"];
const WINDOWS_ALLOWLIST = [
  "PATH", "PATHEXT", "SystemRoot", "SystemDrive", "ComSpec", "WINDIR", "USERPROFILE",
  "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "USERNAME",
];

export function shellEnv() {
  const env = {};
  for (const key of IS_WINDOWS ? WINDOWS_ALLOWLIST : UNIX_ALLOWLIST) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  env.LANG = env.LANG || "C.UTF-8";
  return env;
}
