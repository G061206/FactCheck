import { createId } from "../utils.js";

export function calculateEvidenceForClaims(claims) {
  const sources = [];
  const claimEvidence = new Map();

  for (const claim of claims) {
    const calculations = [
      calculateChange(claim.normalizedClaim),
      calculatePercentComparison(claim.normalizedClaim)
    ].filter(Boolean);

    if (!calculations.length) {
      claimEvidence.set(claim.id, []);
      continue;
    }

    const ids = calculations.map((calculation) => {
      const source = {
        id: createId("src"),
        title: calculation.title,
        url: "",
        publisher: "FactCheck Calculator",
        publishedAt: "",
        retrievedAt: new Date().toISOString(),
        snippet: calculation.snippet,
        reliabilityHint: "calculation"
      };
      sources.push(source);
      return source.id;
    });

    claimEvidence.set(claim.id, ids);
  }

  return {
    sources,
    claimEvidence,
    provider: "calculation"
  };
}

function calculateChange(text) {
  const match = String(text || "").match(/从\s*(\d+(?:\.\d+)?)\s*(元|美元|万元|亿元|%|％)?\s*(?:涨|增|升|提高|上涨|增长)\s*(?:到|至)\s*(\d+(?:\.\d+)?)/);
  if (!match) {
    return null;
  }

  const from = Number(match[1]);
  const to = Number(match[3]);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from === 0) {
    return null;
  }

  const delta = to - from;
  const percent = (delta / from) * 100;
  const multiple = to / from;
  const unit = match[2] || "";
  const nearDoubleNote = /翻倍|一倍|快一倍|接近一倍/.test(text)
    ? `；如果原文称“快一倍/翻倍”，该涨幅距离 100% 相差 ${formatNumber(100 - percent)} 个百分点`
    : "";

  return {
    title: "本地计算：数值涨幅",
    snippet: `从 ${formatNumber(from)}${unit} 到 ${formatNumber(to)}${unit}，差值为 ${formatNumber(delta)}${unit}，涨幅为 ${formatNumber(percent)}%，新值约为原值的 ${formatNumber(multiple)} 倍${nearDoubleNote}。`
  };
}

function calculatePercentComparison(text) {
  const matches = [...String(text || "").matchAll(/(\d+(?:\.\d+)?)\s*[%％]/g)]
    .map((match) => Number(match[1]))
    .filter((value) => Number.isFinite(value));

  if (matches.length < 2) {
    return null;
  }

  const [first, second] = matches;
  if (second === 0) {
    return null;
  }

  const ratio = (first / second) * 100;
  const halfNote = /一半|半/.test(text)
    ? `；第一个数值是第二个数值的 ${formatNumber(ratio)}%，${ratio < 50 ? "低于" : "不低于"}一半`
    : "";

  return {
    title: "本地计算：百分比对比",
    snippet: `${formatNumber(first)}% 与 ${formatNumber(second)}% 对比，前者是后者的 ${formatNumber(ratio)}%${halfNote}。`
  };
}

function formatNumber(value) {
  return Number(value.toFixed(2)).toString();
}
