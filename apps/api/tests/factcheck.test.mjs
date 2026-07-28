import assert from "node:assert/strict";
import { extractClaims, runFactCheck } from "../src/factcheck.mjs";
import { calculateEvidenceForClaims } from "../src/providers/calculation.mjs";
import { generateWithOpenAI } from "../src/providers/openai.mjs";
import { searchEvidenceForClaims } from "../src/providers/search.mjs";

const sampleText = "2024 年某平台宣布用户数超过 1 亿。该报告称同比增长 20%。我觉得这个产品很好用。";

const claims = extractClaims(sampleText);
assert.ok(claims.length >= 2, "should extract factual claims");
assert.ok(claims.some((claim) => claim.type === "numeric" || claim.type === "time_fact"), "should infer claim type");

const result = await runFactCheck(
  {
    pageTitle: "测试页面",
    pageUrl: "https://www.zhihu.com/question/1",
    site: "zhihu",
    text: sampleText,
    locale: "zh-CN",
    mode: "balanced"
  },
  {
    extractClaimsWithOpenAI: async () => null,
    searchEvidenceForClaims: async (testClaims) => ({
      sources: [],
      claimEvidence: new Map(testClaims.map((claim) => [claim.id, []])),
      provider: "test"
    }),
    generateWithOpenAI: async () => null
  }
);

assert.equal(result.status, "completed");
assert.equal(result.report.summary.verdict, "uncertain");
assert.ok(result.report.input.textHash, "should include text hash");
assert.ok(result.report.claims.length >= 1, "should include claim reports");

const apiKeyResult = await runFactCheck(
  {
    pageTitle: "测试页面",
    pageUrl: "https://www.zhihu.com/question/1",
    site: "zhihu",
    text: sampleText,
    locale: "zh-CN",
    mode: "balanced",
    provider: {
      type: "openaiApiKey",
      apiKey: "sk-test",
      baseUrl: "https://api.openai.com/v1",
      model: "test-model"
    }
  },
  {
    extractClaimsWithOpenAI: async () => ({
      claims: [
        {
          claim: "某平台宣布用户数超过 1 亿",
          originalText: "2024 年某平台宣布用户数超过 1 亿。",
          type: "numeric",
          verificationMethod: "search",
          searchQueries: ["某平台 用户数 超过 1 亿"]
        }
      ]
    }),
    searchEvidenceForClaims: async (testClaims) => ({
      sources: [],
      claimEvidence: new Map(testClaims.map((claim) => {
        assert.equal(claim.normalizedClaim, "某平台宣布用户数超过 1 亿");
        assert.deepEqual(claim.searchQueries, ["某平台 用户数 超过 1 亿"]);
        return [claim.id, []];
      })),
      provider: "test"
    }),
    generateWithOpenAI: async ({ input }) => {
      assert.equal(input.provider.type, "openaiApiKey");
      assert.equal(input.provider.model, "test-model");
      return null;
    }
  }
);

assert.equal(apiKeyResult.status, "completed");

const hardenedReportResult = await runFactCheck(
  {
    pageTitle: "异常模型输出测试",
    pageUrl: "https://example.com/article?secret=not-forwarded-by-extension",
    text: "甲公司在 2025 年发布了新产品。乙机构称该产品销量达到 100 万。",
    provider: {
      type: "openaiApiKey",
      apiKey: "sk-test",
      baseUrl: "https://api.openai.com/v1",
      model: "test-model"
    }
  },
  {
    extractClaimsWithOpenAI: async () => ({
      claims: [
        { claim: "甲公司在 2025 年发布了新产品" },
        { claim: "该产品销量达到 100 万" }
      ]
    }),
    searchEvidenceForClaims: async (testClaims) => {
      const sources = testClaims.map((claim, index) => ({
        id: `src_${index}`,
        title: `来源 ${index}`,
        url: `https://source.example/${index}`,
        snippet: "测试证据"
      }));
      return {
        sources,
        claimEvidence: new Map(testClaims.map((claim, index) => [claim.id, [`src_${index}`]])),
        provider: "test"
      };
    },
    generateWithOpenAI: async ({ claims }) => ({
      model: { provider: "test", model: "malformed" },
      report: {
        summary: { verdict: "true", confidence: 1, oneSentence: "测试", caveats: [] },
        claims: [
          {
            id: claims[0].id,
            verdict: "true",
            confidence: 1,
            explanation: "合法条目",
            evidenceIds: ["src_0"]
          },
          {
            id: claims[0].id,
            verdict: "false",
            confidence: 1,
            explanation: "重复条目",
            evidenceIds: ["src_0"]
          },
          {
            id: "unknown_claim",
            verdict: "true",
            confidence: 1,
            explanation: "未知条目",
            evidenceIds: ["src_0"]
          }
        ]
      }
    })
  }
);

assert.equal(hardenedReportResult.report.claims.length, 2);
assert.equal(
  new Set(hardenedReportResult.report.claims.map((claim) => claim.id)).size,
  2,
  "model output must not duplicate or invent claim IDs"
);
assert.equal(
  hardenedReportResult.report.claims.some((claim) => claim.id === "unknown_claim"),
  false
);

const calculationEvidence = calculateEvidenceForClaims([
  {
    id: "clm_calc",
    normalizedClaim: "会员费从228元涨到418元，涨了快一倍"
  },
  {
    id: "clm_pct",
    normalizedClaim: "NBA常规赛收视率0.38%，CBA是0.9%，连人家一半都不到"
  }
]);
assert.equal(calculationEvidence.sources.length, 2);
assert.match(calculationEvidence.sources[0].snippet, /83\.33%/);
assert.match(calculationEvidence.sources[1].snippet, /42\.22%/);

const originalFetch = globalThis.fetch;
const originalNoProxy = process.env.NO_PROXY;
process.env.NO_PROXY = [originalNoProxy, "api.search.brave.com"].filter(Boolean).join(",");
globalThis.fetch = async (url, options) => {
  assert.equal(url.hostname, "api.search.brave.com");
  assert.equal(options.headers["x-subscription-token"], "brave-test");
  return Response.json({
    web: {
      results: [
        {
          title: "Brave test result",
          url: "https://example.com/fact",
          description: "A source snippet.",
          profile: { name: "Example" },
          age: "2026-05-22"
        }
      ]
    }
  });
};

try {
  const evidence = await searchEvidenceForClaims(
    [
      {
        id: "clm_test",
        normalizedClaim: "2026 年测试事实。"
      }
    ],
    {
      braveApiKey: "brave-test",
      locale: "zh-CN"
    }
  );

  assert.equal(evidence.provider, "brave");
  assert.equal(evidence.sources.length, 1);
  assert.equal(evidence.webSearchCount, 1);
  assert.equal(evidence.sources[0].publisher, "Example");
  assert.deepEqual(evidence.claimEvidence.get("clm_test"), [evidence.sources[0].id]);
} finally {
  globalThis.fetch = originalFetch;
  if (originalNoProxy === undefined) {
    delete process.env.NO_PROXY;
  } else {
    process.env.NO_PROXY = originalNoProxy;
  }
}

globalThis.fetch = async () => Response.json({
  choices: [
    {
      message: {
        content: JSON.stringify({
          schema: {
            summary: {
              verdict: "uncertain",
              confidence: 0.5,
              oneSentence: "schema wrapped",
              caveats: []
            },
            claims: []
          }
        })
      }
    }
  ]
});

try {
  const aiResult = await generateWithOpenAI({
    input: {
      provider: {
        type: "openaiApiKey",
        apiKey: "sk-test",
        baseUrl: "https://api.openai.com/v1",
        model: "test-model"
      },
      pageTitle: "测试",
      pageUrl: "https://example.test",
      capturedAt: new Date().toISOString()
    },
    claims: [],
    sources: [],
    claimEvidence: new Map()
  });

  assert.equal(aiResult.report.summary.oneSentence, "schema wrapped");
} finally {
  globalThis.fetch = originalFetch;
}

console.log("Factcheck API tests passed.");
