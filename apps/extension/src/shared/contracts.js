export const FACTCHECK_MESSAGE = {
  CHECK: "FACTCHECK_CHECK",
  TOGGLE: "FACTCHECK_TOGGLE",
  PROGRESS: "FACTCHECK_PROGRESS"
};

export const VERDICT = {
  TRUE: "true",
  MOSTLY_TRUE: "mostly_true",
  MIXED: "mixed",
  UNCERTAIN: "uncertain",
  MOSTLY_FALSE: "mostly_false",
  FALSE: "false",
  NOT_CHECKABLE: "not_checkable"
};

export const PROVIDER_PRESETS = {
  dashscope: {
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen3.6-plus"
  },
  openai: {
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4.1-mini"
  },
  deepseek: {
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-v4-flash"
  }
};

export const DEFAULT_SETTINGS = {
  saveHistory: false,
  aiProvider: {
    type: "openaiApiKey",
    providerPreset: "dashscope",
    openaiApiKey: "",
    openaiBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    openaiModel: "qwen3.6-plus",
    braveSearchApiKey: ""
  },
  enabledSites: {
    zhihu: true,
    weixin: true,
    weibo: false,
    x: false,
    medium: false,
    generic: false
  },
  ballPosition: null
};
