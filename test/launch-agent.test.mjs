import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { activateAgent } from "../scripts/launch-agent.mjs";

const hasGuiLaunchd = process.platform === "darwin" &&
  spawnSync("/bin/launchctl", ["print", "gui/" + process.getuid()], { stdio: "ignore" }).status === 0;

test("an upgrade and a failed upgrade both survive a slow launchd bootout", { skip: !hasGuiLaunchd }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "copilot-launch-test-"));
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  const target = { port, label: "com.local.codex-copilot.test." + process.pid,
    plistPath: join(dir, "service.plist"), logDir: dir };
  const script = join(dir, "server.mjs");
  await writeFile(script, `
    import { createServer } from "node:http";
    const version = process.argv[3];
    const server = createServer((req, res) => {
      res.end(version === "broken" ? "invalid health response" : JSON.stringify({
        service: "codex-copilot", status: "listening", pid: process.pid, version
      }));
    }).listen(Number(process.argv[2]), "127.0.0.1");
    process.once("SIGTERM", () => setTimeout(() => process.exit(0), 650));
  `);
  const health = async () => (await fetch("http://127.0.0.1:" + port + "/health")).json();
  let remove;
  try {
    remove = await activateAgent(script, "v1", null, target);
    const original = await readFile(target.plistPath);
    const restore = await activateAgent(script, "v2", original, target);
    assert.equal((await health()).version, "v2");
    await restore();
    assert.equal((await health()).version, "v1");
    await assert.rejects(activateAgent(script, "broken", original, target), SyntaxError);
    assert.equal((await health()).version, "v1");
    assert.deepEqual(await readFile(target.plistPath), original);
  } finally {
    try { await remove?.(); } finally { await rm(dir, { recursive: true, force: true }); }
  }
});
