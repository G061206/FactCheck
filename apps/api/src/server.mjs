import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";
import { runFactCheck } from "./factcheck.mjs";

const MAX_BODY_BYTES = 256 * 1024;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 20;

export function createFactCheckServer() {
  const rateLimit = createRateLimiter();

  return createServer(async (req, res) => {
    try {
      applySecurityHeaders(res);

      if (!applyCors(req, res)) {
        return sendJson(res, 403, {
          error: {
            code: "ORIGIN_NOT_ALLOWED",
            message: "请求来源未获授权。"
          }
        });
      }

      if (req.method === "OPTIONS") {
        return sendJson(res, 204, null);
      }

      const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

      if (req.method === "GET" && url.pathname === "/api/health") {
        return sendJson(res, 200, {
          ok: true,
          service: "factcheck-api",
          time: new Date().toISOString()
        });
      }

      if (req.method === "POST" && url.pathname === "/api/check") {
        rateLimit(req);
        assertAuthorized(req);
        assertJsonRequest(req);
        const body = await readJson(req);
        const result = await runFactCheck(body);
        return sendJson(res, 200, result);
      }

      if (req.method === "POST" && url.pathname === "/api/feedback") {
        rateLimit(req);
        assertAuthorized(req);
        assertJsonRequest(req);
        await readJson(req);
        return sendJson(res, 202, {
          ok: true,
          status: "accepted"
        });
      }

      return sendJson(res, 404, {
        error: {
          code: "NOT_FOUND",
          message: "接口不存在。"
        }
      });
    } catch (error) {
      const status = error.statusCode || 500;
      return sendJson(res, status, {
        error: {
          code: error.code || "INTERNAL_ERROR",
          message: status >= 500 ? "核验服务暂时不可用。" : error.message
        }
      });
    }
  });
}

export function startFactCheckServer(
  port = Number(globalThis.process?.env?.PORT || 8787),
  host = globalThis.process?.env?.HOST || "127.0.0.1"
) {
  if (!isLoopbackHost(host) && !globalThis.process?.env?.FACTCHECK_API_TOKEN) {
    throw new Error("Refusing to expose FactCheck API without FACTCHECK_API_TOKEN.");
  }

  const server = createFactCheckServer();
  server.listen(port, host, () => {
    const address = server.address();
    const listeningPort = typeof address === "object" && address ? address.port : port;
    console.log(`FactCheck API listening on http://${host}:${listeningPort}`);
  });
  return server;
}

if (isCliEntry()) {
  startFactCheckServer();
}

async function readJson(req) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error("请求体过大。");
      error.statusCode = 413;
      error.code = "PAYLOAD_TOO_LARGE";
      throw error;
    }
    chunks.push(chunk);
  }

  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) {
    return {};
  }

  try {
    return JSON.parse(text);
  } catch {
    const error = new Error("请求 JSON 格式错误。");
    error.statusCode = 400;
    error.code = "BAD_JSON";
    throw error;
  }
}

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  if (status === 204) {
    return res.end();
  }
  return res.end(JSON.stringify(body));
}

function isCliEntry() {
  const entry = globalThis.process?.argv?.[1];
  return Boolean(entry && import.meta.url === pathToFileURL(entry).href);
}

function applySecurityHeaders(res) {
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "no-referrer");
}

function applyCors(req, res) {
  const origin = String(req.headers.origin || "");
  if (!origin) {
    return true;
  }

  const allowedOrigins = new Set(
    String(process.env.FACTCHECK_ALLOWED_ORIGINS || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  );
  if (!allowedOrigins.has(origin)) {
    return false;
  }

  res.setHeader("access-control-allow-origin", origin);
  res.setHeader("vary", "origin");
  res.setHeader("access-control-allow-methods", "GET,POST,OPTIONS");
  res.setHeader("access-control-allow-headers", "content-type,authorization");
  return true;
}

function assertAuthorized(req) {
  const configuredToken = String(process.env.FACTCHECK_API_TOKEN || "");
  if (!configuredToken) {
    if (isLoopbackAddress(req.socket.remoteAddress)) {
      return;
    }
    throw createHttpError(401, "AUTH_REQUIRED", "接口需要身份验证。");
  }

  const authorization = String(req.headers.authorization || "");
  const suppliedToken = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  const expected = Buffer.from(configuredToken);
  const supplied = Buffer.from(suppliedToken);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
    throw createHttpError(401, "AUTH_REQUIRED", "接口需要身份验证。");
  }
}

function assertJsonRequest(req) {
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  if (!contentType.startsWith("application/json")) {
    throw createHttpError(415, "UNSUPPORTED_MEDIA_TYPE", "请求必须使用 application/json。");
  }
}

function createRateLimiter() {
  const buckets = new Map();
  return (req) => {
    const key = String(req.socket.remoteAddress || "unknown");
    const now = Date.now();
    const bucket = buckets.get(key);
    if (!bucket || now - bucket.startedAt >= RATE_LIMIT_WINDOW_MS) {
      buckets.set(key, { startedAt: now, count: 1 });
      if (buckets.size > 1024) {
        for (const [bucketKey, value] of buckets) {
          if (now - value.startedAt >= RATE_LIMIT_WINDOW_MS) {
            buckets.delete(bucketKey);
          }
        }
      }
      return;
    }
    bucket.count += 1;
    if (bucket.count > RATE_LIMIT_MAX_REQUESTS) {
      throw createHttpError(429, "RATE_LIMITED", "请求过于频繁，请稍后重试。");
    }
  };
}

function createHttpError(statusCode, code, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

function isLoopbackHost(host) {
  return ["127.0.0.1", "::1", "localhost"].includes(String(host).toLowerCase());
}

function isLoopbackAddress(address) {
  const value = String(address || "").toLowerCase();
  return value === "::1" || value === "127.0.0.1" || value.startsWith("::ffff:127.");
}
