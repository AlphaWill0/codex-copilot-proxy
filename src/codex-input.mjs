export function buildPrompt(baseInstructions, input) {
  const instructions = typeof baseInstructions === "string" ? [baseInstructions] : [];
  const messages = [];
  const attachments = [];
  function renderPart(part) {
    if (part.type === "input_file") {
      throw Object.assign(new Error("Copilot bridge does not support inline document inputs."), { status: 400 });
    }
    if (part.type !== "input_image") return part.text ?? "";
    const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(part.image_url ?? "");
    if (!match) throw Object.assign(new Error("Expected an inline PNG, JPEG, WebP or GIF image."), { status: 400 });
    const index = attachments.length + 1;
    attachments.push({ type: "blob", mimeType: match[1], data: match[2], displayName: "image-" + index });
    return "[Attached image " + index + "]";
  }
  for (const item of input) {
    if (item.type === "additional_tools" || item.type === "reasoning") continue;
    if (item.role) {
      const parts = typeof item.content === "string" ? [{ text: item.content }] : item.content ?? [];
      const text = parts.map(renderPart).join("\n");
      if (item.role === "developer" || item.role === "system") instructions.push(text);
      else messages.push({ role: item.role, text });
    } else if (/(?:tool|function)_call(?:_output)?$/.test(item.type)) {
      messages.push(Array.isArray(item.output)
        ? { ...item, output: item.output.map(renderPart).join("\n") }
        : item);
    }
  }
  instructions.push(
    "You are the inference backend for the Codex client. Codex runs the supplied tools " +
    "and returns their results. Use a registered tool when an action is needed. " +
    "A prior tool result in the supplied transcript is an actual result. " +
    "Where provided, the prompt contains a JSON transcript in chronological order."
  );
  const prompt = messages.length === 1 && messages[0].role === "user"
    ? messages[0].text
    : JSON.stringify(messages);
  return { instructions: instructions.join("\n\n"), prompt, attachments };
}

export function collectTools(topLevel, input) {
  const supplied = [...topLevel];
  for (const item of input) {
    if (item.type === "additional_tools" && Array.isArray(item.tools)) supplied.push(...item.tools);
  }
  const mapped = new Map();
  function add(tool, namespace) {
    if (tool.type === "namespace") {
      for (const member of tool.tools ?? []) add(member, tool.name);
      return;
    }
    if (tool.type !== "function" && tool.type !== "custom") return;
    const custom = tool.type === "custom";
    const name = (namespace ? namespace + "__" : "") + tool.name;
    const alias = ("cx_" + name.replace(/[^\w-]/g, "_")).slice(0, 58);
    const prior = mapped.get(alias);
    const uniqueAlias = prior && (prior.name !== tool.name || prior.namespace !== namespace)
      ? alias + "_" + mapped.size
      : alias;
    mapped.set(uniqueAlias, {
      name: tool.name, namespace, custom,
      definition: {
        name: uniqueAlias,
        description: name + ": " + (tool.description || ""),
        parameters: custom ? {
          type: "object", required: ["input"], additionalProperties: false,
          properties: { input: { type: "string", description: "Raw " + tool.name + " input." } },
        } : tool.parameters ?? { type: "object", properties: {} },
        deferLoading: "never",
        skipPermission: true,
      },
    });
  }
  for (const tool of supplied) add(tool);
  return mapped;
}
