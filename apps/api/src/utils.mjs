import { createHash, randomUUID } from "node:crypto";

export function createId(prefix = "chk") {
  return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 18)}`;
}

export function sha256(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

export function normalizeText(value) {
  return String(value || "")
    .replace(/[\u200b-\u200f\u202a-\u202e]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function truncate(value, maxLength) {
  const text = String(value || "");
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, maxLength - 1)}…`;
}

export function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

export function safeUrl(value) {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      return "";
    }
    return url.toString();
  } catch {
    return "";
  }
}
