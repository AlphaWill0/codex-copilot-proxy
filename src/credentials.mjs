import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { userInfo } from "node:os";

const keychainService = "com.local.codex-copilot";

export async function readLocalKey(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
      throw new Error("The bridge key must be an owner-private regular file.");
    }
    const key = (await file.readFile("utf8")).trim();
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("The bridge key must be 32 bytes encoded as hex.");
    return key;
  } finally {
    await file.close();
  }
}

export function saveToken(token) {
  const account = userInfo().username;
  if (!/^[\w.-]+$/.test(account) || !/^[\w.-]+$/.test(token)) {
    throw new Error("Invalid account or token format.");
  }
  execFileSync("/usr/bin/security", ["-i"], {
    input: "add-generic-password -U -s " + keychainService + " -a " +
      account + " -T /usr/bin/security -w " + token + "\n",
    stdio: ["pipe", "ignore", "ignore"],
    timeout: 30000,
  });
  if (readToken() !== token) throw new Error("Keychain update failed.");
}

export function deleteToken() {
  execFileSync("/usr/bin/security", ["delete-generic-password", "-s", keychainService, "-a", userInfo().username],
    { stdio: ["ignore", "ignore", "ignore"], timeout: 30000 });
}

export function readToken() {
  return execFileSync("/usr/bin/security", [
    "find-generic-password", "-s", keychainService, "-a", userInfo().username, "-w",
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30000 }).trim();
}
