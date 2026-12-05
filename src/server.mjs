import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { CopilotClient, RuntimeConnection } from "@microsoft/copilot-sdk";
import { handleRequest } from "./copilot-request.mjs";
import { readLocalKey, readToken } from "./credentials.mjs";

const port = Number(process.argv[2] ?? 49281);
if (!Number.isInteger(port) || port < (process.send ? 0 : 1) || port > 65535) throw new Error("Invalid listen port.");
const key = await readLocalKey(process.argv[3] ?? join(homedir(), ".local/share/codex-copilot/bridge.key"));
const token = process.env.COPILOT_GITHUB_TOKEN || readToken();
if (!token) throw new Error("Missing GitHub Copilot token.");
const runtimeDir = await mkdtemp(join(tmpdir(), "codex-copilot-"));
const client = new CopilotClient({
  mode: "empty",
  runtime: RuntimeConnection.forSpawnedStdio({ workingDirectory: runtimeDir, baseDirectory: runtimeDir }),
  github: { token, useLoggedInUser: false },
});

const server = createServer((request, response) => {
  if (request.method === "GET" && request.url === "/health") {
    response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    response.end(JSON.stringify({ service: "codex-copilot", status: "listening", pid: process.pid }));
    return;
  }
  handleRequest(client, token, runtimeDir, key, request, response).catch(error => {
    if (response.destroyed) return;
    const status = error.status ?? 502;
    const message = status >= 500 ? "GitHub Copilot request failed. Check the token, model access and service availability." : error.message;
    if (response.headersSent) {
      response.end("event: error\ndata: " + JSON.stringify({ type: "error", code: "copilot_error", message }) + "\n\n");
    } else {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message } }));
    }
  });
});

try {
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  if (process.send) {
    await client.start();
    const models = (await client.listModels()).filter(model => model.policy?.state !== "disabled" &&
      (!model.provider || model.provider.kind === "copilot"));
    process.send({ port: server.address().port, models: models.map(model => model.id) });
  }
  await new Promise(resolve => {
    process.once("SIGTERM", resolve);
    process.once("SIGINT", resolve);
  });
} finally {
  server.close();
  server.closeAllConnections();
  try { await client.stop(); } finally { await rm(runtimeDir, { recursive: true, force: true }); }
}
