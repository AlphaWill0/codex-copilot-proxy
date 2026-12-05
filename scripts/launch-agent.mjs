import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const label = "com.local.codex-copilot";
const domain = "gui/" + process.getuid();
export const plistPath = join(homedir(), "Library/LaunchAgents", label + ".plist");
export const logDir = join(homedir(), "Library/Logs/codex-copilot");
const defaultAgent = { label, plistPath, logDir, port: 49281 };

export async function readOptional(path) {
  try { return await readFile(path); } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

export async function replacePrivateFile(path, contents) {
  if (contents === null) return rm(path, { force: true });
  const temporary = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temporary, contents, { flag: "wx", mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function describeJob(job) {
  const result = spawnSync("/bin/launchctl", ["print", job], { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status === 0) return result.stdout;
  if (result.status === 113 || /Could not find service/i.test(result.stderr)) return null;
  throw new Error("launchctl could not inspect the login service (exit " + result.status + ").");
}

function launchctl(...args) {
  execFileSync("/bin/launchctl", args, { stdio: ["ignore", "ignore", "pipe"], timeout: 20000 });
}

async function unload(job) {
  launchctl("bootout", job);
  // bootout returns while launchd is still terminating the old process.
  const deadline = Date.now() + 35000;
  while (describeJob(job) !== null) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for launchd to remove " + job);
    await delay(100);
  }
}

async function register(path) {
  const deadline = Date.now() + 12000;
  for (;;) {
    try {
      launchctl("bootstrap", domain, path);
      return;
    } catch (error) {
      // launchctl can report EIO while launchd finishes a preceding bootout.
      if (![5, 37].includes(error.status) || Date.now() >= deadline) throw error;
      await delay(200);
    }
  }
}

async function waitForHealth(job, port, allowLegacy = false) {
  const deadline = Date.now() + 20000;
  do {
    const pid = Number(describeJob(job)?.match(/^\s*pid = (\d+)$/m)?.[1]);
    if (pid) {
      try {
        const res = await fetch("http://127.0.0.1:" + port + "/health", {
          redirect: "error", signal: AbortSignal.timeout(1000),
        });
        if (res.ok) {
          const health = await res.json();
          if (health.service === "codex-copilot" && health.status === "listening" &&
              (health.pid === pid || (allowLegacy && health.pid == null))) return;
        }
      } catch (error) {
        if (!["ECONNREFUSED", "ECONNRESET", "UND_ERR_SOCKET"].includes(error.cause?.code) &&
            error.name !== "TimeoutError") throw error;
      }
    }
    await delay(150);
  } while (Date.now() < deadline);
  throw new Error("The launch agent did not become healthy: " + job);
}

export async function activateAgent(serverPath, keyPath, previousPlist, target = defaultAgent) {
  const { label, plistPath, logDir, port } = target;
  const job = domain + "/" + label;
  const wasLoaded = describeJob(job) !== null;
  if (wasLoaded && !previousPlist) throw new Error("Cannot restore the loaded job without its previous plist.");
  await mkdir(dirname(plistPath), { recursive: true });
  await mkdir(logDir, { recursive: true, mode: 0o700 });
  const spec = {
    Label: label, ProgramArguments: [process.execPath, serverPath, String(port), keyPath],
    RunAtLoad: true, KeepAlive: true, ThrottleInterval: 10, Umask: 0o077,
    StandardOutPath: join(logDir, "requests.jsonl"), StandardErrorPath: join(logDir, "service.log"),
  };
  const plist = execFileSync("/usr/bin/plutil", ["-convert", "xml1", "-o", "-", "--", "-"], {
    input: JSON.stringify(spec), stdio: ["pipe", "pipe", "inherit"],
  });
  let registered = false;
  let replacing = false;
  async function restore() {
    if (registered && describeJob(job) !== null) await unload(job);
    await replacePrivateFile(plistPath, previousPlist);
    if (wasLoaded) {
      if (!describeJob(job)) await register(plistPath);
      await waitForHealth(job, port, true);
    }
  }
  try {
    if (wasLoaded) {
      replacing = true;
      await unload(job);
    }
    await replacePrivateFile(plistPath, plist);
    replacing = true;
    await register(plistPath);
    registered = true;
    await waitForHealth(job, port);
    return restore;
  } catch (error) {
    if (replacing) {
      try { await restore(); } catch (rollback) {
        throw new AggregateError([error, rollback], "Failed to activate the new proxy and restore the previous proxy.");
      }
    }
    throw error;
  }
}
