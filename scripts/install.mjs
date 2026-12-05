import { execFileSync, fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deleteToken, readLocalKey, readToken, saveToken } from "../src/credentials.mjs";
import { configureCodex, withCodexConfig } from "./configure-codex.mjs";
import { activateAgent, logDir, plistPath, readOptional, replacePrivateFile } from "./launch-agent.mjs";
import { verifyRouting } from "./verify.mjs";

process.umask(0o077);
const codex = process.argv[2];
const release = fileURLToPath(new URL("../", import.meta.url));
const serverPath = join(release, "src/server.mjs");
const catalogPath = join(release, "models.json");
const state = join(homedir(), ".local/share/codex-copilot");
const keyPath = join(state, "bridge.key");
const configPath = join(resolve(process.env.CODEX_HOME || join(homedir(), ".codex")), "config.toml");

async function verifyCandidate(token, preferredModel) {
  const scratch = await mkdtemp(join(tmpdir(), "codex-copilot-setup-"));
  const logFile = join(scratch, "requests.jsonl");
  const log = await open(logFile, "wx", 0o600);
  const child = fork(serverPath, ["0", keyPath], {
    cwd: scratch, execArgv: [], stdio: ["ignore", log.fd, "inherit", "ipc"],
    env: { ...process.env, COPILOT_GITHUB_TOKEN: token },
  });
  const exited = once(child, "exit");
  try {
    const ready = await Promise.race([
      once(child, "message", { signal: AbortSignal.timeout(60000) }).then(([message]) => message),
      exited.then(() => { throw new Error("Copilot startup or model discovery failed. Check the token and model access."); }),
    ]);
    const bundled = JSON.parse(execFileSync(codex, ["debug", "models", "--bundled"], {
      cwd: scratch, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 30000,
    }));
    const available = new Set(ready.models);
    const models = bundled.models.filter(model => available.has(model.slug)).map(model => ({
      ...model, prefer_websockets: false, use_responses_lite: false, supports_parallel_tool_calls: false,
    }));
    const selected = models.find(m => m.slug === preferredModel) ?? models.find(m => m.slug === "gpt-6.2-astra") ?? models[0];
    if (!selected) throw new Error("Codex and this Copilot token have no supported model in common.");
    const receipt = await verifyRouting({ port: ready.port, keyFile: keyPath, logFile, model: selected.slug });
    console.log("Copilot verified:", JSON.stringify(receipt));
    await replacePrivateFile(catalogPath, JSON.stringify({ models: [selected, ...models.filter(m => m !== selected)] }));
    return selected.slug;
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    const deadline = setTimeout(() => child.kill("SIGKILL"), 8000);
    try { await exited; } finally {
      clearTimeout(deadline);
      await log.close();
      await rm(scratch, { recursive: true, force: true });
    }
  }
}

async function install() {
  let supplied = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) supplied += chunk;
  supplied = supplied.trim();
  let previousToken;
  try { previousToken = readToken(); } catch (error) {
    if (error.status !== 44 || !supplied) throw new Error("Cannot read the Copilot credential from the login Keychain.");
  }
  const token = supplied || previousToken;
  if (!token) throw new Error("A GitHub Copilot token is required.");
  await mkdir(dirname(configPath), { recursive: true, mode: 0o700 });
  const previousPlist = await readOptional(plistPath);
  const previousConfig = await readOptional(configPath);
  const { config } = await withCodexConfig(codex, release, call => call("config/read", {}));
  try {
    await writeFile(keyPath, randomBytes(32).toString("hex") + "\n", { mode: 0o600, flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  await readLocalKey(keyPath);
  const model = await verifyCandidate(token, config.model);
  const recovery = join(release, "recovery");
  await mkdir(recovery, { mode: 0o700 });
  if (previousPlist) await replacePrivateFile(join(recovery, "previous.plist"), previousPlist);
  if (previousConfig) await replacePrivateFile(join(recovery, "config.toml"), previousConfig);
  let undoAgent;
  let configWritten;
  let tokenChanged = false;
  try {
    if (supplied && supplied !== previousToken) {
      tokenChanged = true;
      saveToken(supplied);
    }
    undoAgent = await activateAgent(serverPath, keyPath, previousPlist);
    const receipt = await verifyRouting({ model, keyFile: keyPath, logFile: join(logDir, "requests.jsonl") });
    const current = await readOptional(configPath);
    if ((current === null) !== (previousConfig === null) || (current && !current.equals(previousConfig))) {
      throw new Error("Codex settings changed during setup. Run the installer again to use the latest settings.");
    }
    await configureCodex(codex, release, { catalogPath, keyPath, model }, async () => {
      configWritten = await readOptional(configPath);
    });
    console.log("Installed for new Codex conversations:", model, "via", receipt.provider);
    console.log("Previous configuration saved in", recovery);
  } catch (error) {
    const failures = [];
    async function recover(action) {
      try { await action(); } catch (failure) { failures.push(failure); }
    }
    if (configWritten) await recover(async () => {
      if (!(await readOptional(configPath))?.equals(configWritten)) throw new Error("Codex settings changed again; use the recovery copy.");
      await replacePrivateFile(configPath, previousConfig);
    });
    if (tokenChanged) await recover(() => previousToken ? saveToken(previousToken) : deleteToken());
    if (undoAgent) await recover(undoAgent);
    if (failures.length) throw new AggregateError([error, ...failures], "Setup and rollback failed. Recovery files: " + recovery);
    throw error;
  }
}

await install();
