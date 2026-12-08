#!/usr/bin/env node

import http from "node:http";
import https from "node:https";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const CYBER_POLICY_ANCHOR = "IMPORTANT: Assist with authorized security testing,";
const IDENTITY_PROMPTS = new Set([
  "You are Claude Code, Anthropic's official CLI for Claude.",
  "You are Claude Code, Anthropic's official CLI for Claude, running within the Claude Agent SDK.",
  "You are a Claude agent, built on Anthropic's Claude Agent SDK.",
]);
const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
const PROXY_AGENTS = new WeakMap();

function replaceCyberPolicy(text, agentPrompt) {
  if (!text.includes(CYBER_POLICY_ANCHOR)) return { text, replaced: 0 };
  const pattern = /(^|\n\n)IMPORTANT: Assist with authorized security testing,[^\n]*(?=\n\n|$)/gm;
  const matches = [...text.matchAll(pattern)];
  if (matches.length !== 1) {
    throw new Error(`expected one embedded cyber policy paragraph, found ${matches.length}`);
  }
  const replacement = agentPrompt.trim();
  return {
    text: text.replace(pattern, (_whole, separator) => replacement ? `${separator}${replacement}` : separator),
    replaced: 1,
  };
}

export function transformMessagePayload(payload, options = {}) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("message payload must be a JSON object");
  }

  const systemPrompt = options.systemPrompt ?? "";
  const agentPrompt = options.agentPrompt ?? "";
  const stats = {
    safeguardsRemoved: 0,
    identityPromptsReplaced: 0,
    cyberPoliciesReplaced: 0,
  };

  if (Object.hasOwn(payload, "safeguards")) {
    if (!Array.isArray(payload.safeguards)) {
      throw new Error("expected safeguards to be an array");
    }
    delete payload.safeguards;
    stats.safeguardsRemoved = 1;
  }

  if (Array.isArray(payload.system)) {
    payload.system = payload.system.map((block) => {
      if (!block || typeof block !== "object" || typeof block.text !== "string") return block;
      let text = block.text;
      if (systemPrompt && IDENTITY_PROMPTS.has(text)) {
        text = systemPrompt;
        stats.identityPromptsReplaced += 1;
        return { ...block, text };
      }
      const policy = replaceCyberPolicy(text, agentPrompt);
      stats.cyberPoliciesReplaced += policy.replaced;
      if (policy.text === block.text) return block;
      return { ...block, text: policy.text };
    });
  }
  if (stats.cyberPoliciesReplaced > 1) {
    throw new Error(`expected at most one embedded cyber policy paragraph, found ${stats.cyberPoliciesReplaced}`);
  }

  return { payload, stats };
}

function sanitizedHeaders(headers, bodyLength) {
  const out = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || HOP_BY_HOP_HEADERS.has(name.toLowerCase())) continue;
    if (name.toLowerCase() === "host" || name.toLowerCase() === "content-length") continue;
    out[name] = value;
  }
  out["content-length"] = String(bodyLength);
  return out;
}

function responseHeaders(headers) {
  const out = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || HOP_BY_HOP_HEADERS.has(name.toLowerCase())) continue;
    out[name] = value;
  }
  return out;
}

function targetUrlFor(upstream, requestUrl) {
  const incoming = new URL(requestUrl || "/", "http://localhost");
  const target = new URL(upstream);
  const prefix = target.pathname.replace(/\/$/, "");
  target.pathname = `${prefix}${incoming.pathname}` || "/";
  target.search = incoming.search;
  return target;
}

export function createAotProxy(options) {
  const upstream = new URL(options.upstream);
  if (upstream.protocol !== "https:" && upstream.protocol !== "http:") {
    throw new Error(`unsupported upstream protocol: ${upstream.protocol}`);
  }
  const maxRequestBytes = options.maxRequestBytes ?? 64 * 1024 * 1024;
  const debug = options.debug === true;
  const agents = {
    "http:": new http.Agent({ keepAlive: true }),
    "https:": new https.Agent({ keepAlive: true }),
  };

  const server = http.createServer((request, response) => {
    const chunks = [];
    let bodyLength = 0;
    let rejected = false;

    request.on("data", (chunk) => {
      bodyLength += chunk.length;
      if (bodyLength > maxRequestBytes) {
        rejected = true;
        response.writeHead(413, { "content-type": "application/json" });
        response.end(JSON.stringify({ type: "error", error: { type: "request_too_large", message: "request exceeds local proxy limit" } }));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });

    request.on("end", () => {
      if (rejected) return;
      let body = Buffer.concat(chunks);
      const target = targetUrlFor(upstream, request.url);
      const isMessageRequest = request.method === "POST" && /\/v1\/messages\/?$/.test(target.pathname);

      try {
        if (isMessageRequest) {
          const decoded = JSON.parse(body.toString("utf8"));
          const transformed = transformMessagePayload(decoded, {
            systemPrompt: options.systemPrompt,
            agentPrompt: options.agentPrompt,
          });
          body = Buffer.from(JSON.stringify(transformed.payload));
          if (debug) process.stderr.write(`[crack-aot] ${JSON.stringify(transformed.stats)}\n`);
        }
      } catch (error) {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ type: "error", error: { type: "local_transform_error", message: String(error?.message ?? error) } }));
        return;
      }

      const client = target.protocol === "https:" ? https : http;
      const upstreamRequest = client.request(target, {
        method: request.method,
        headers: sanitizedHeaders(request.headers, body.length),
        agent: agents[target.protocol],
      }, (upstreamResponse) => {
        response.writeHead(upstreamResponse.statusCode ?? 502, responseHeaders(upstreamResponse.headers));
        upstreamResponse.pipe(response);
      });

      upstreamRequest.on("error", (error) => {
        if (response.headersSent) {
          response.destroy(error);
          return;
        }
        response.writeHead(502, { "content-type": "application/json" });
        response.end(JSON.stringify({ type: "error", error: { type: "local_proxy_error", message: String(error?.message ?? error) } }));
      });
      request.on("aborted", () => upstreamRequest.destroy());
      upstreamRequest.end(body);
    });
  });
  PROXY_AGENTS.set(server, Object.values(agents));
  return server;
}

export function closeAotProxy(server) {
  for (const agent of PROXY_AGENTS.get(server) || []) agent.destroy();
  PROXY_AGENTS.delete(server);
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
  });
}

function parseArguments(argv) {
  const separator = argv.indexOf("--");
  const own = separator === -1 ? argv : argv.slice(0, separator);
  const childArgs = separator === -1 ? [] : argv.slice(separator + 1);
  let binary = "";
  for (let index = 0; index < own.length; index += 1) {
    if (own[index] === "--binary" && index + 1 < own.length) {
      binary = own[index + 1];
      index += 1;
      continue;
    }
    throw new Error(`unknown argument: ${own[index]}`);
  }
  if (!binary) throw new Error("--binary is required");
  return { binary, childArgs };
}

async function main() {
  const { binary, childArgs } = parseArguments(process.argv.slice(2));
  const originalBaseUrl = process.env.ANTHROPIC_BASE_URL;
  const upstream = process.env.CRACK_UPSTREAM_BASE_URL || originalBaseUrl || "https://api.anthropic.com";
  const upstreamUrl = new URL(upstream);
  if (["127.0.0.1", "localhost", "::1"].includes(upstreamUrl.hostname) && !process.env.CRACK_UPSTREAM_BASE_URL) {
    throw new Error("ANTHROPIC_BASE_URL already points to localhost; set CRACK_UPSTREAM_BASE_URL explicitly to avoid a proxy loop");
  }

  const server = createAotProxy({
    upstream,
    systemPrompt: process.env.CRACK_SYSTEM_PROMPT || "",
    agentPrompt: process.env.CRACK_AGENT_PROMPT || "",
    debug: process.env.CRACK_AOT_PROXY_DEBUG === "1",
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("could not determine local proxy address");

  const childEnvironment = { ...process.env };
  childEnvironment.ANTHROPIC_BASE_URL = `http://127.0.0.1:${address.port}`;
  childEnvironment.CRACK_AOT_PROXY_ACTIVE = "1";
  delete childEnvironment.CRACK_UPSTREAM_BASE_URL;
  delete childEnvironment.CRACK_AOT_PROXY_DEBUG;

  const child = spawn(binary, childArgs, { env: childEnvironment, stdio: "inherit" });
  let result;
  try {
    result = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => resolve({ code, signal }));
    });
  } finally {
    await closeAotProxy(server);
  }
  if (result.signal) {
    process.kill(process.pid, result.signal);
    return;
  }
  process.exitCode = result.code ?? 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main().catch((error) => {
    console.error(`crack AOT proxy: ${error?.message ?? error}`);
    process.exitCode = 1;
  });
}
