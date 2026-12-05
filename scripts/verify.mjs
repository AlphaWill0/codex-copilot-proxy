import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { readLocalKey } from "../src/credentials.mjs";

export async function verifyRouting({ model = "gpt-6.2-astra", port = 49281,
  keyFile = join(homedir(), ".local/share/codex-copilot/bridge.key"),
  logFile = join(homedir(), "Library/Logs/codex-copilot/requests.jsonl") } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid loopback port.");
  const key = await readLocalKey(keyFile);
  const log = await open(logFile, "r");
  try {
    let offset = (await log.stat()).size;
    const nonce = "route-" + randomUUID();
    const reply = await fetch("http://127.0.0.1:" + port + "/v1/responses", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(250000),
      headers: { authorization: "Bearer " + key, "content-type": "application/json" },
      body: JSON.stringify({ model, stream: true, instructions: "Reply with exactly the string provided by the user.", input: nonce }),
    });
    if (!reply.ok) throw new Error("Proxy returned HTTP " + reply.status);
    const events = (await reply.text()).split(/\r?\n/).filter(line => line.startsWith("data: "))
      .map(line => JSON.parse(line.slice(6)));
    const response = events.find(event => event.type === "response.completed")?.response;
    const output = response?.output?.flatMap(item => item.content ?? []).map(part => part.text).join("");
    if (!response?.id || response.model !== model || output?.trim() !== nonce || events.some(e => e.type === "error")) {
      throw new Error("No completed response matching the model and random challenge.");
    }
    let pending = "";
    for (let attempt = 0; attempt < 20; attempt++) {
      const size = (await log.stat()).size;
      if (size < offset) throw new Error("Usage log was truncated during verification.");
      if (size > offset) {
        const stream = log.createReadStream({ start: offset, end: size - 1, autoClose: false, encoding: "utf8" });
        for await (const chunk of stream) pending += chunk;
        offset = size;
        const lines = pending.split("\n");
        pending = lines.pop();
        for (const line of lines.filter(Boolean)) {
          const row = JSON.parse(line);
          if (row.responseId !== response.id) continue;
          const usage = row.usage;
          if (row.upstream !== "github-copilot-sdk" || row.model !== model || row.result !== "text" ||
              usage?.provider !== "copilot" || usage.model !== model || !(usage.inputTokens > 0 && usage.outputTokens > 0) ||
              usage.inputTokens !== response.usage?.input_tokens || usage.outputTokens !== response.usage?.output_tokens) {
            throw new Error("The SDK did not report matching Copilot model and token counts for this response.");
          }
          return { responseId: response.id, model, provider: usage.provider, inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens, totalNanoAiu: usage.totalNanoAiu, aiCreditsStatus: usage.aiCreditsStatus };
        }
      }
      await delay(50);
    }
    throw new Error("No SDK usage record found for response " + response.id);
  } finally {
    await log.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log(JSON.stringify(await verifyRouting({ model: process.argv[2] }), null, 2));
}
