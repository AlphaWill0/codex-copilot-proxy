import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

export const providerId = "local-github-copilot";

export async function withCodexConfig(binary, cwd, action) {
  const child = spawn(binary, ["app-server", "--listen", "stdio://"], {
    cwd, stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout });
  const replies = lines[Symbol.asyncIterator]();
  let id = 0;
  const timer = setTimeout(() => child.kill(), 30000);
  async function call(method, params) {
    const requestId = ++id;
    child.stdin.write(JSON.stringify({ id: requestId, method, params }) + "\n");
    for (;;) {
      const { done, value } = await replies.next();
      if (done) throw new Error("Codex exited while handling " + method);
      const reply = JSON.parse(value);
      if (reply.id !== requestId) continue;
      if (reply.error) throw new Error("Codex " + method + " failed: " + reply.error.message);
      return reply.result;
    }
  }
  try {
    await once(child, "spawn");
    await call("initialize", { clientInfo: { name: "codex-copilot-proxy", version: "1.0.0" } });
    child.stdin.write('{"method":"initialized"}\n');
    return await action(call);
  } finally {
    clearTimeout(timer);
    lines.close();
    child.stdin.end();
    child.kill();
  }
}

export async function configureCodex(binary, workingDir, { catalogPath, keyPath, model }, onWritten) {
  const provider = {
    name: "GitHub Copilot (local proxy)", base_url: "http://127.0.0.1:49281/v1",
    wire_api: "responses", supports_websockets: false, requires_openai_auth: false,
    supports_standalone_web_search: false,
    capabilities: { external_web_access: false, remote_compaction: "unsupported" },
    auth: { command: "/bin/cat", args: [keyPath] },
  };
  await withCodexConfig(binary, workingDir, async call => {
    const values = { model, model_provider: providerId, model_catalog_json: catalogPath,
      ["model_providers." + providerId]: provider };
    const edits = Object.entries(values).map(([keyPath, value]) => ({ keyPath, value, mergeStrategy: "replace" }));
    const write = await call("config/batchWrite", { edits });
    await onWritten?.();
    if (write.status !== "ok") throw new Error("A higher-priority setting overrides the Copilot configuration.");
    const { config } = await call("config/read", {});
    const effective = config.model_providers?.[providerId];
    if (config.model_provider !== providerId || config.model !== model || config.model_catalog_json !== catalogPath ||
        effective?.base_url !== provider.base_url || effective?.auth?.args?.[0] !== keyPath) {
      throw new Error("Codex did not read back the configured Copilot provider.");
    }
  });
}
