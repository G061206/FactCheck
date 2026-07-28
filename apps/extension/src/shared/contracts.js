export const FACTCHECK_MESSAGE = {
  CHECK: "FACTCHECK_CHECK",
  TOGGLE: "FACTCHECK_TOGGLE",
  PROGRESS: "FACTCHECK_PROGRESS",
  GET_PUBLIC_SETTINGS: "FACTCHECK_GET_PUBLIC_SETTINGS",
  UPDATE_BALL_POSITION: "FACTCHECK_UPDATE_BALL_POSITION",
  GET_BYOK_SETTINGS: "FACTCHECK_GET_BYOK_SETTINGS",
  SAVE_BYOK_SETTINGS: "FACTCHECK_SAVE_BYOK_SETTINGS",
  TEST_BYOK_CONNECTIONS: "FACTCHECK_TEST_BYOK_CONNECTIONS"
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
  credentialPersistence: "session",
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
