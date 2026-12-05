import { buildPrompt, collectTools } from "./codex-input.mjs";
import { createResponse } from "./response-stream.mjs";

export async function handleRequest(client, token, runtimeDir, bridgeKey, request, response) {
  if (request.headers.authorization !== "Bearer " + bridgeKey) {
    throw Object.assign(new Error("Bridge authentication required."), { status: 401 });
  }
  if (request.method !== "POST" || request.url !== "/v1/responses") {
    throw Object.assign(new Error("The bridge supports POST /v1/responses."), { status: 404 });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 16 * 1024 * 1024) {
      throw Object.assign(new Error("Request exceeds the bridge size limit."), { status: 413 });
    }
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const model = body.model ?? "gpt-6.2-sol";
  if (typeof model !== "string" || !/^[\w./:-]{1,128}$/.test(model)) {
    throw Object.assign(new Error("Invalid model identifier."), { status: 400 });
  }
  const input = typeof body.input === "string"
    ? [{ role: "user", content: body.input }]
    : body.input ?? [];
  const { instructions, prompt, attachments } = buildPrompt(body.instructions, input);
  const tools = collectTools(body.tools ?? [], input);
  const result = createResponse(response, model);
  let reportedUsage;

  let finish;
  const toolResult = new Promise(resolve => { finish = resolve; });
  let session;
  const disconnect = () => finish({ disconnected: true });
  response.on("close", disconnect);
  try {
    session = await client.createSession({
      model,
      reasoningEffort: body.reasoning?.effort === "ultra" ? "max" : body.reasoning?.effort,
      workingDirectory: runtimeDir,
      github: { token },
      tools: {
        availableTools: ["custom:*"],
        definitions: [...tools.values()].map(tool => tool.definition),
      },
      systemMessage: { mode: "append", content: instructions },
      state: { infiniteSessions: { enabled: false }, enableCrossSessionStore: false },
      events: {
        streaming: true,
        onEvent(event) {
          if (event.type === "assistant.message_delta") {
            result.delta(event.data.deltaContent);
          } else if (event.type === "assistant.usage") {
            result.usage(event.data);
            const data = event.data;
            reportedUsage = {
              model: /^[\w./:-]{1,128}$/.test(data.model ?? "") ? data.model : undefined,
              provider: ["copilot", "loki"].includes(data.provider?.kind) ? data.provider.kind : undefined,
              inputTokens: Number.isFinite(data.inputTokens) ? data.inputTokens : undefined,
              outputTokens: Number.isFinite(data.outputTokens) ? data.outputTokens : undefined,
              costMultiplier: Number.isFinite(data.cost) ? data.cost : undefined,
              totalNanoAiu: Number.isFinite(data.copilotUsage?.totalNanoAiu) ? data.copilotUsage.totalNanoAiu : undefined,
              aiCreditsStatus: ["complete", "partial", "unavailable"].includes(data.aiCreditsStatus) ? data.aiCreditsStatus : undefined,
            };
          } else if (event.type === "external_tool.requested") {
            const tool = tools.get(event.data.toolName);
            finish({ tool, arguments: event.data.arguments });
          }
        },
      },
    });
    if (response.destroyed) return;
    const outcome = await Promise.race([
      session.sendAndWait({ prompt, attachments }, 240000).then(message => ({ message })),
      toolResult,
    ]);
    if (outcome.disconnected) return;
    if (outcome.tool) {
      result.finishText(undefined, "commentary");
      result.tool(outcome.tool, outcome.arguments);
    } else {
      const text = outcome.message?.data.content;
      if (!text && !result.hasText()) throw new Error("Copilot returned an empty response.");
      result.finishText(text, "final_answer");
    }
    console.log(JSON.stringify({
      responseId: result.id,
      time: new Date().toISOString(), upstream: "github-copilot-sdk", model,
      result: outcome.tool ? "tool" : "text", usage: reportedUsage,
    }));
    result.complete();
  } finally {
    response.off("close", disconnect);
    if (session) {
      await session.abort().catch(() => {});
      await session.disconnect().catch(() => {});
      await client.deleteSession(session.sessionId).catch(() => {});
    }
  }
}
