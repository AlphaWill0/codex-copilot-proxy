import { randomUUID } from "node:crypto";

export function createResponse(response, model) {
  const id = "resp_" + randomUUID().replaceAll("-", "");
  let sequence = 0;
  const output = [];
  let message;
  let text = "";
  let usage;
  const envelope = { id, model, object: "response", created_at: Math.floor(Date.now() / 1000) };
  function send(type, fields) {
    if (response.destroyed || response.writableEnded) return;
    response.write("event: " + type + "\ndata: " +
      JSON.stringify({ type, sequence_number: sequence++, ...fields }) + "\n\n");
  }
  function start() {
    if (response.headersSent) return;
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    send("response.created", { response: { ...envelope, status: "in_progress", output: [] } });
  }
  function delta(chunk) {
    if (!chunk) return;
    start();
    if (!message) {
      message = { type: "message", role: "assistant", id: "msg_" + randomUUID(), content: [] };
      send("response.output_item.added", { output_index: output.length, item: message });
    }
    text += chunk;
    send("response.output_text.delta", {
      item_id: message.id, output_index: output.length, content_index: 0, delta: chunk,
    });
  }
  return {
    id,
    delta,
    hasText: () => Boolean(text),
    usage(data) {
      if (!Number.isFinite(data.inputTokens) || !Number.isFinite(data.outputTokens)) return;
      usage = {
        input_tokens: data.inputTokens,
        output_tokens: data.outputTokens,
        total_tokens: data.inputTokens + data.outputTokens,
        input_tokens_details: { cached_tokens: data.cacheReadTokens ?? 0 },
        output_tokens_details: { reasoning_tokens: data.reasoningTokens ?? 0 },
      };
    },
    finishText(finalText, phase) {
      if (!text && finalText) delta(finalText);
      if (!message) return;
      const item = {
        ...message, phase, status: "completed",
        content: [{ type: "output_text", text: finalText || text, annotations: [] }],
      };
      send("response.output_item.done", { output_index: output.length, item });
      output.push(item);
    },
    tool(tool, args) {
      start();
      const item = {
        type: tool.custom ? "custom_tool_call" : "function_call",
        id: "fc_" + randomUUID(), call_id: "call_" + randomUUID(),
        name: tool.name, namespace: tool.namespace,
      };
      const field = tool.custom ? "input" : "arguments";
      send("response.output_item.added", { output_index: output.length, item: { ...item, [field]: "" } });
      item[field] = tool.custom ? args?.input ?? "" : JSON.stringify(args ?? {});
      send("response.output_item.done", { output_index: output.length, item });
      output.push(item);
    },
    complete() {
      send("response.completed", { response: { ...envelope, status: "completed", output, usage } });
      response.end();
    },
  };
}
