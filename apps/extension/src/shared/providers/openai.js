const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_OPENAI_MODEL = "gpt-4.1-mini";

export async function extractCheckableClaimsWithOpenAI({ input }) {
  const provider = normalizeOpenAIProvider(input.provider);
  if (!provider.apiKey) {
    return null;
  }

  const requestBody = {
    model: provider.model,
    temperature: 0,
    max_tokens: 2200,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content: [
          "你是事实核验任务规划助手。",
          "你的任务不是判断真伪，而是先从原文中列出最值得核实的事实清单。",
          "只提取可被公开来源、搜索结果或简单计算核实的事实性主张。",
          "排除纯观点、情绪、修辞、价值判断和无法客观验证的感受。",
          "将复合长句拆成单一可核实事实；保留原文中的时间、地点、人物、机构、数字和因果关系。",
          "每条事实都给出一条短搜索词；涉及涨幅、比例、时间差、金额换算等可计算内容时，verificationMethod 设为 calculation，否则设为 search。",
          "最多返回 8 条，按重要性和可核实性排序。",
          "返回对象必须在顶层包含 claims 字段。",
          "输出严格 JSON，不要 Markdown。"
        ].join("\n")
      },
      {
        role: "user",
        content: JSON.stringify({
          outputSchema: {
            claims: [
              {
                claim: "单一、明确、可核实的事实主张",
                originalText: "对应原文片段",
                type: "numeric|policy|science_or_medical|time_fact|entity_fact|general_fact",
                verificationMethod: "search|calculation",
                searchQueries: ["适合搜索引擎的短查询词"]
              }
            ]
          },
          page: {
            title: input.pageTitle,
            url: input.pageUrl,
            capturedAt: input.capturedAt
          },
          text: input.text
        })
      }
    ]
  };

  if (shouldDisableDashScopeThinking(provider)) {
    requestBody.enable_thinking = false;
  }

  const body = await postChatCompletionJson(provider, requestBody);
  return normalizeGeneratedReport(body);
}

export async function generateWithOpenAI({ input, claims, sources, claimEvidence }) {
  const provider = normalizeOpenAIProvider(input.provider);
  if (!provider.apiKey) {
    return null;
  }

  const evidenceByClaim = claims.map((claim) => ({
    id: claim.id,
    claim: claim.normalizedClaim,
    evidence: (claimEvidence.get(claim.id) || [])
      .map((sourceId) => sources.find((source) => source.id === sourceId))
      .filter(Boolean)
      .map((source) => ({
        id: source.id,
        title: source.title,
        url: source.url,
        publisher: source.publisher,
        snippet: source.snippet,
        reliabilityHint: source.reliabilityHint
      }))
  }));

  const requestBody = {
    model: provider.model,
    temperature: 0.1,
    max_tokens: 3000,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content: [
          "你是事实核验助手。",
          "只核验事实性主张，不把观点当事实。",
          "必须基于提供的 evidence 判断；证据不足时返回 uncertain。",
          "不要编造来源或没有证据的细节。",
          "summary.oneSentence、summary.caveats 和每条 claim.explanation 必须使用简体中文。",
          "claim.explanation 中不要出现 evidence id、source id 或 src_ 开头的内部编号；需要提到证据时，用来源标题或发布方名称。",
          "返回对象必须在顶层包含 summary 和 claims 字段。",
          "不要把结果包在 schema、report、data 或其他外层字段里。",
          "输出严格 JSON，不要 Markdown。"
        ].join("\n")
      },
      {
        role: "user",
        content: JSON.stringify({
          outputSchema: {
            summary: {
              verdict: "true|mostly_true|mixed|uncertain|mostly_false|false|not_checkable",
              confidence: "0..1",
              oneSentence: "string",
              caveats: ["string"]
            },
            claims: [
              {
                id: "same claim id",
                verdict: "true|mostly_true|mixed|uncertain|mostly_false|false|not_checkable",
                confidence: "0..1",
                explanation: "string",
                evidenceIds: ["source id"]
              }
            ]
          },
          page: {
            title: input.pageTitle,
            url: input.pageUrl,
            capturedAt: input.capturedAt
          },
          instruction: "Return only one JSON object matching outputSchema at the top level.",
          evidenceCitationRule: "Use evidenceIds only in the evidenceIds array. Do not mention ids such as src_xxx in natural-language explanations; cite source titles or publishers instead.",
          claims: evidenceByClaim
        })
      }
    ]
  };

  if (shouldDisableDashScopeThinking(provider)) {
    requestBody.enable_thinking = false;
  }

  const body = await postChatCompletionJson(provider, requestBody);
  return {
    model: {
      provider: "openai-compatible",
      model: provider.model,
      generatedAt: new Date().toISOString()
    },
    report: normalizeGeneratedReport(body)
  };
}

export function normalizeOpenAIProvider(provider = {}) {
  return {
    type: "openaiApiKey",
    apiKey: String(provider.apiKey || "").trim(),
    baseUrl: String(provider.baseUrl || DEFAULT_BASE_URL).trim(),
    model: String(provider.model || DEFAULT_OPENAI_MODEL).trim(),
    braveSearchApiKey: String(provider.braveSearchApiKey || "").trim()
  };
}

async function postChatCompletionJson(provider, requestBody) {
  const baseUrl = provider.baseUrl.replace(/\/+$/, "");
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${provider.apiKey}`,
      "content-type": "application/json"
    },
    body: JSON.stringify(requestBody)
  });

  if (!response.ok) {
    throw new Error(`OpenAI-compatible provider failed: ${response.status}`);
  }

  const body = await response.json();
  const content = body.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error("OpenAI-compatible provider returned empty content.");
  }

  return JSON.parse(content);
}

function normalizeGeneratedReport(value) {
  if (value?.summary || value?.claims) {
    return value;
  }
  if (value?.schema?.summary || value?.schema?.claims) {
    return value.schema;
  }
  if (value?.report?.summary || value?.report?.claims) {
    return value.report;
  }
  return value;
}

function shouldDisableDashScopeThinking(provider) {
  return provider.baseUrl.includes("dashscope.aliyuncs.com") && /^qwen/i.test(provider.model || "");
}
