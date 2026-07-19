import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { runFactCheck } from "./factcheck.mjs";

const MAX_BODY_BYTES = 256 * 1024;

export function createFactCheckServer() {
  return createServer(async (req, res) => {
    try {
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
        const body = await readJson(req);
        const result = await runFactCheck(body);
        return sendJson(res, 200, result);
      }

      if (req.method === "POST" && url.pathname === "/api/feedback") {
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

export function startFactCheckServer(port = Number(globalThis.process?.env?.PORT || 8787)) {
  const server = createFactCheckServer();
  server.listen(port, () => {
    console.log(`FactCheck API listening on http://localhost:${port}`);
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
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-methods", "GET,POST,OPTIONS");
  res.setHeader("access-control-allow-headers", "content-type,authorization");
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
