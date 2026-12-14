// Real Antigravity-MITM requests (Gemini-internal: { request: { contents, ... } }) → OpenAI.
import { describe, it, expect } from "vitest";
import "./registerAll.js";
import { translateRequest, translateResponse, initState } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { AntigravityExecutor } from "../../open-sse/executors/antigravity.js";
import { openaiToAntigravityRequest } from "../../open-sse/translator/request/openai-to-gemini.js";
import { ANTIGRAVITY_DEFAULT_SYSTEM } from "../../open-sse/config/appConstants.js";

const AG2O = (req) =>
  translateRequest(FORMATS.ANTIGRAVITY, FORMATS.OPENAI, "m", { request: req }, true, null, null);

describe("Antigravity → OpenAI", () => {
  // antigravity-to-openai.js — content with BOTH functionResponse and functionCall/text
  // previously returned toolResults early → dropped tool calls / text (fixed in #2225)
  it("functionResponse + functionCall in same content keeps both", () => {
    const out = AG2O({
      contents: [{
        role: "model",
        parts: [
          { functionResponse: { id: "c1", name: "prev", response: { result: "done" } } },
          { functionCall: { id: "c2", name: "next", args: {} } },
        ],
      }],
    });
    const json = JSON.stringify(out);
    expect(json, "functionCall lost when sharing content with functionResponse").toContain("\"next\"");
  });

  // antigravity-to-openai.js:167 — functionCall without id gets a random Date.now() id
  // KNOWN BUG: unstable id breaks matching with its functionResponse
  it("functionCall without id keeps a stable matchable id", () => {
    const out = AG2O({
      contents: [
        { role: "model", parts: [{ functionCall: { name: "search", args: { q: "x" } } }] },
        { role: "user", parts: [{ functionResponse: { name: "search", response: { result: "r" } } }] },
      ],
    });
    const asst = out.messages.find((m) => m.tool_calls);
    const tool = out.messages.find((m) => m.role === "tool");
    expect(tool?.tool_call_id, "id mismatch between call and response").toBe(asst?.tool_calls?.[0]?.id);
  });

  // antigravity-to-openai.js:144-147 — signature-only part handling (regression guard)
  it("signature-only part does not produce empty text", () => {
    const out = AG2O({
      contents: [{ role: "model", parts: [{ thoughtSignature: "sig", text: "" }] }],
    });
    const asst = out.messages.find((m) => m.role === "assistant");
    const content = asst?.content;
    const hasEmpty = Array.isArray(content)
      ? content.some((c) => c.type === "text" && c.text === "")
      : content === "";
    expect(hasEmpty, "empty text part emitted").toBe(false);
  });
});

describe("Antigravity → Claude", () => {
  it("tool call input_json_delta includes Anthropic index", () => {
    const state = initState(FORMATS.CLAUDE);
    const events = translateResponse(FORMATS.ANTIGRAVITY, FORMATS.CLAUDE, {
      response: {
        responseId: "resp-1",
        modelVersion: "gemini-pro-agent",
        candidates: [{
          content: {
            role: "model",
            parts: [{ functionCall: { name: "bash", args: { command: "git status" } } }],
          },
          finishReason: "STOP",
          index: 0,
        }],
      },
    }, state);

    const jsonDelta = events.find(
      (event) => event.type === "content_block_delta" && event.delta?.type === "input_json_delta"
    );
    expect(jsonDelta).toMatchObject({ index: expect.any(Number) });
    expect(JSON.parse(jsonDelta.delta.partial_json)).toEqual({ command: "git status" });
  });
});

describe("Antigravity executor", () => {
  it("preserves a Responses API forced function choice", () => {
    const out = translateRequest(FORMATS.OPENAI_RESPONSES, FORMATS.ANTIGRAVITY, "gemini-3.7-flash-high", {
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "Read package.json" }] }],
      tools: [{
        type: "function",
        name: "read_file",
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      }],
      tool_choice: { type: "function", name: "read_file" },
    }, true, { projectId: "project-1", connectionId: "conn-1" }, "antigravity");

    expect(out.request.toolConfig).toEqual({
      functionCallingConfig: {
        mode: "ANY",
        allowedFunctionNames: ["read_file"],
      },
    });
  });

  it("adds a system-level forced-function instruction", () => {
    const out = openaiToAntigravityRequest("gemini-3.7-flash-high", {
      messages: [{ role: "user", content: "Do not call any tool." }],
      tools: [{
        type: "function",
        function: {
          name: "read_file",
          parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
        },
      }],
      tool_choice: { type: "function", function: { name: "read_file" } },
    }, true, { projectId: "project-1", connectionId: "conn-1" });

    expect(out.request.systemInstruction?.parts?.map((part) => part.text).join("\n") || "")
      .toContain('You must call function "read_file" before responding.');
  });

  it("keeps a forced function choice when executor rebuilds Antigravity request", () => {
    const body = openaiToAntigravityRequest("gemini-3.7-flash-high", {
      messages: [{ role: "user", content: "Read package.json" }],
      tools: [{
        type: "function",
        function: {
          name: "read_file",
          parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
        },
      }],
      tool_choice: { type: "function", function: { name: "read_file" } },
    }, true, { projectId: "project-1", connectionId: "conn-1" });

    const out = new AntigravityExecutor().transformRequest("gemini-3.7-flash-high", body, true, {
      projectId: "project-1",
      connectionId: "conn-1",
    });

    expect(out.request.toolConfig).toEqual({
      functionCallingConfig: {
        mode: "ANY",
        allowedFunctionNames: ["read_file"],
      },
    });
  });

  it.each(["optional", "~optional"])("strips %s from nested tool schemas", (annotation) => {
    const out = new AntigravityExecutor().transformRequest("gemini-2.5-pro", {
      request: {
        contents: [{ role: "user", parts: [{ text: "hi" }] }],
        tools: [{
          functionDeclarations: [{
            name: "lookup",
            description: "Lookup a value",
            parameters: {
              type: "object",
              properties: {
                query: {
                  type: "string",
                  description: "Search query",
                  [annotation]: true,
                },
              },
            },
          }],
        }],
      },
    }, true, { projectId: "project-1", connectionId: "conn-1" });

    const query = out.request.tools[0].functionDeclarations[0].parameters.properties.query;
    expect(query).toEqual({ type: "string", description: "Search query" });
  });

  it("leads with the Antigravity identity for Gemini-backed models", () => {
    const credentials = { projectId: "project-1", connectionId: "conn-1" };
    const envelope = openaiToAntigravityRequest("gemini-3.5-flash-low", {
      messages: [
        { role: "system", content: "USER_SYSTEM_PROMPT" },
        { role: "user", content: "hello" },
      ],
    }, true, credentials);
    const out = new AntigravityExecutor().transformRequest("gemini-3.5-flash-low", envelope, true, credentials);

    const system = JSON.stringify(out.request.systemInstruction);
    expect(system).toContain("USER_SYSTEM_PROMPT");
    expect(out.request.systemInstruction.parts[0].text).toBe(ANTIGRAVITY_DEFAULT_SYSTEM);
    expect(system).not.toContain("Please ignore the following [ignore]");
  });

  it("leads with the Antigravity identity for Claude-backed models", () => {
    const credentials = { projectId: "project-1", connectionId: "conn-1" };
    const envelope = openaiToAntigravityRequest("claude-opus-4-6-thinking", {
      messages: [
        { role: "system", content: "USER_SYSTEM_PROMPT" },
        { role: "user", content: "hello" },
      ],
    }, true, credentials);
    const out = new AntigravityExecutor().transformRequest("claude-opus-4-6-thinking", envelope, true, credentials);

    const system = JSON.stringify(out.request.systemInstruction);
    expect(system).toContain("USER_SYSTEM_PROMPT");
    expect(out.request.systemInstruction.parts[0].text).toBe(ANTIGRAVITY_DEFAULT_SYSTEM);
    expect(system).not.toContain("Please ignore the following [ignore]");
  });
});

// "Requests ending with a model turn are not supported" — Gemini rejects a
// contents array whose LAST turn is role "model". A trailing assistant message
// (bare text, or a dangling functionCall with no functionResponse) must not
// leave the request ending on a model turn.
describe("Antigravity request trailing model turn guard", () => {
  it("ends on a user turn after a trailing bare-text assistant message (shared normalizer appends a user turn)", () => {
    const out = openaiToAntigravityRequest("gemini-3.5-flash-low", {
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "hello" },
        { role: "assistant", content: "previous draft answer" },
      ],
    }, true, { projectId: "project-1", connectionId: "conn-1" });

    const roles = out.request.contents.map((c) => c.role);
    expect(roles.at(-1)).toBe("user");
  });

  it("ends on a user turn after a trailing assistant with a dangling functionCall (no functionResponse)", () => {
    const out = openaiToAntigravityRequest("gemini-3.5-flash-low", {
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "what is the weather?" },
        { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: "{ \"city\": \"hanoi\" }" } }] },
      ],
    }, true, { projectId: "project-1", connectionId: "conn-1" });

    const roles = out.request.contents.map((c) => c.role);
    expect(roles.at(-1)).toBe("user");
  });
});
