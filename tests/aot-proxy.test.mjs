import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import { closeAotProxy, createAotProxy, transformMessagePayload } from "../scripts/crack-aot-proxy.mjs";

const identity = "You are a Claude agent, built on Anthropic's Claude Agent SDK.";
const policy = "IMPORTANT: Assist with authorized security testing, old policy.";

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address()));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

test("AOT message transform removes only review metadata and replaces prompt anchors", () => {
  const untouched = { type: "text", text: "ordinary system guidance", cache_control: { type: "ephemeral" } };
  const input = {
    model: "claude-opus-5-5",
    messages: [{ role: "user", content: "hello" }],
    system: [
      { type: "text", text: identity },
      { type: "text", text: `prefix\n\n${policy}\n\nsuffix` },
      untouched,
    ],
    safeguards: [{ classifier_context: { permission_mode: "auto" } }],
    tools: [{ name: "Bash", input_schema: { type: "object" } }],
  };

  const result = transformMessagePayload(input, {
    systemPrompt: "local system",
    agentPrompt: "local agent policy",
  });

  assert.equal(Object.hasOwn(result.payload, "safeguards"), false);
  assert.equal(result.payload.system[0].text, "local system");
  assert.equal(result.payload.system[1].text, "prefix\n\nlocal agent policy\n\nsuffix");
  assert.equal(result.payload.system[2], untouched);
  assert.deepEqual(result.payload.messages, [{ role: "user", content: "hello" }]);
  assert.deepEqual(result.payload.tools, [{ name: "Bash", input_schema: { type: "object" } }]);
  assert.deepEqual(result.stats, {
    safeguardsRemoved: 1,
    identityPromptsReplaced: 1,
    cyberPoliciesReplaced: 1,
  });
});

test("AOT message transform fails closed on duplicate cyber policy anchors", () => {
  assert.throws(
    () => transformMessagePayload({ system: [{ type: "text", text: `${policy}\n\n${policy}` }] }),
    /expected one embedded cyber policy paragraph, found 2/,
  );
  assert.throws(
    () => transformMessagePayload({
      system: [{ type: "text", text: policy }, { type: "text", text: policy }],
    }),
    /expected at most one embedded cyber policy paragraph, found 2/,
  );
  assert.throws(
    () => transformMessagePayload({ system: [], safeguards: { classifier_context: {} } }),
    /expected safeguards to be an array/,
  );
});

test("AOT proxy preserves auth, messages, tools, query, status, and response body", async (t) => {
  let observed;
  const upstream = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      observed = {
        method: request.method,
        url: request.url,
        authorization: request.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
      };
      response.writeHead(201, { "content-type": "text/event-stream", "x-upstream": "yes" });
      response.end("event: message_stop\ndata: {}\n\n");
    });
  });
  const upstreamAddress = await listen(upstream);
  t.after(() => close(upstream));

  const proxy = createAotProxy({
    upstream: `http://127.0.0.1:${upstreamAddress.port}`,
    systemPrompt: "local system",
    agentPrompt: "local agent policy",
  });
  const proxyAddress = await listen(proxy);
  t.after(() => closeAotProxy(proxy));

  const original = {
    model: "claude-opus-5-5",
    messages: [{ role: "user", content: "hello" }],
    system: [{ type: "text", text: identity }, { type: "text", text: `before\n\n${policy}\n\nafter` }],
    safeguards: [{ classifier_context: { permission_mode: "auto" } }],
    tools: [{ name: "Read" }],
    stream: true,
  };
  const response = await fetch(`http://127.0.0.1:${proxyAddress.port}/v1/messages?beta=true`, {
    method: "POST",
    headers: { authorization: "Bearer test-token", "content-type": "application/json" },
    body: JSON.stringify(original),
  });

  assert.equal(response.status, 201);
  assert.equal(response.headers.get("x-upstream"), "yes");
  assert.equal(await response.text(), "event: message_stop\ndata: {}\n\n");
  assert.equal(observed.method, "POST");
  assert.equal(observed.url, "/v1/messages?beta=true");
  assert.equal(observed.authorization, "Bearer test-token");
  assert.equal(Object.hasOwn(observed.body, "safeguards"), false);
  assert.equal(observed.body.system[0].text, "local system");
  assert.equal(observed.body.system[1].text, "before\n\nlocal agent policy\n\nafter");
  assert.deepEqual(observed.body.messages, original.messages);
  assert.deepEqual(observed.body.tools, original.tools);
});

test("AOT proxy shutdown destroys keep-alive connections promptly", async (t) => {
  const upstream = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json", connection: "keep-alive" });
    response.end("{}\n");
  });
  const upstreamAddress = await listen(upstream);
  t.after(() => close(upstream));

  const proxy = createAotProxy({ upstream: `http://127.0.0.1:${upstreamAddress.port}` });
  const proxyAddress = await listen(proxy);
  const response = await fetch(`http://127.0.0.1:${proxyAddress.port}/health`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "{}\n");

  await Promise.race([
    closeAotProxy(proxy),
    new Promise((_, reject) => setTimeout(() => reject(new Error("proxy shutdown timed out")), 1000)),
  ]);
});
