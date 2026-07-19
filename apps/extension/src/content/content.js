(() => {
  if (window.__factcheckFloatingBallLoaded || window.top !== window) {
    return;
  }
  window.__factcheckFloatingBallLoaded = true;

  const FACTCHECK_MESSAGE = {
    CHECK: "FACTCHECK_CHECK",
    TOGGLE: "FACTCHECK_TOGGLE",
    PROGRESS: "FACTCHECK_PROGRESS"
  };

  const CHECK_PROGRESS_STEPS = [
    {
      id: "prepare",
      title: "准备文本",
      detail: "清理文本、页面信息和模型配置。"
    },
    {
      id: "extract",
      title: "提取待核实事实",
      detail: "从原文里找出可公开查证的事实主张。"
    },
    {
      id: "plan",
      title: "生成查证任务",
      detail: "去重、拆分复合事实，并整理搜索词和计算任务。"
    },
    {
      id: "evidence",
      title: "检索与计算证据",
      detail: "搜索网页证据，同时执行比例、涨幅等本地计算。"
    },
    {
      id: "judge",
      title: "综合判断",
      detail: "基于证据逐条判断结论和置信度。"
    },
    {
      id: "report",
      title: "生成报告",
      detail: "整理摘要、事实列表、来源和限制说明。"
    }
  ];

  const DEFAULT_SETTINGS = {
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

  const MAX_TEXT_CHARS = 100000;
  const site = detectSite(location.hostname);
  const state = {
    host: null,
    shadow: null,
    settings: DEFAULT_SETTINGS,
    currentPayload: null,
    isChecking: false,
    currentRequestId: null
  };

  init();

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === FACTCHECK_MESSAGE.TOGGLE) {
      openPreview();
      return;
    }
    if (message?.type === FACTCHECK_MESSAGE.PROGRESS) {
      handleProgress(message.payload);
    }
  });

  async function init() {
    state.settings = await loadSettings();
    if (!isEnabledForSite(site, state.settings)) {
      return;
    }
    mountUi();
  }

  async function loadSettings() {
    const result = await chrome.storage.local.get({ factcheckSettings: DEFAULT_SETTINGS });
    return {
      ...DEFAULT_SETTINGS,
      ...result.factcheckSettings,
      aiProvider: {
        ...DEFAULT_SETTINGS.aiProvider,
        ...(result.factcheckSettings?.aiProvider || {})
      },
      enabledSites: {
        ...DEFAULT_SETTINGS.enabledSites,
        ...(result.factcheckSettings?.enabledSites || {})
      }
    };
  }

  function mountUi() {
    const host = document.createElement("div");
    host.id = "factcheck-floating-root";
    host.setAttribute("aria-live", "polite");
    host.style.position = "fixed";
    host.style.inset = "0";
    host.style.zIndex = "2147483647";
    host.style.pointerEvents = "none";

    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>${styles()}</style>
      <button class="fc-ball" title="AI 事实核验" aria-label="AI 事实核验">
        <span class="fc-ball-icon" aria-hidden="true">✓</span>
      </button>
      <section class="fc-drawer" aria-label="AI 事实核验结果">
        <div class="fc-drawer-header">
          <div class="fc-brand-line">
            <span class="fc-header-mark" aria-hidden="true">✓</span>
            <div>
              <div class="fc-title">AI 事实核验</div>
              <div class="fc-subtitle">证据优先的页面核验</div>
            </div>
          </div>
          <button class="fc-icon-btn" data-action="close" title="关闭" aria-label="关闭">×</button>
        </div>
        <div class="fc-drawer-body"></div>
      </section>
      <div class="fc-toast" hidden></div>
    `;

    document.documentElement.appendChild(host);
    state.host = host;
    state.shadow = shadow;

    const ball = shadow.querySelector(".fc-ball");
    applyBallPosition(ball, state.settings.ballPosition);
    enableDrag(ball);
    ball.addEventListener("click", openPreview);
    shadow.querySelector('[data-action="close"]').addEventListener("click", closeDrawer);
  }

  function openPreview() {
    if (state.isChecking) {
      return;
    }
    if (!state.shadow) {
      mountUi();
    }

    openDrawer();
    renderCaptureOptions();
  }

  function renderCaptureOptions() {
    const selectedText = normalizeText(String(window.getSelection?.() || ""));
    const selectionDisabled = selectedText.length < 8 ? " disabled" : "";
    const selectionMeta = selectedText.length >= 8
      ? `${selectedText.length} 字符`
      : "当前没有选中文本";

    renderBody(`
      <div class="fc-section fc-workflow-card">
        <div class="fc-section-head">
          <div>
            <div class="fc-kicker">核验范围</div>
            <div class="fc-section-title">选择要发送给模型的文本</div>
          </div>
          <span class="fc-mini-pill">${escapeHtml(site)}</span>
        </div>
        <div class="fc-choice-list">
          <button class="fc-choice"${selectionDisabled} data-capture-mode="selection">
            <span class="fc-choice-icon" aria-hidden="true">T</span>
            <span class="fc-choice-copy">
              <span>选中文本</span>
              <small>${escapeHtml(selectionMeta)}</small>
            </span>
          </button>
          <button class="fc-choice" data-capture-mode="answer">
            <span class="fc-choice-icon" aria-hidden="true">A</span>
            <span class="fc-choice-copy">
              <span>当前答案全文</span>
              <small>${site === "zhihu" ? "优先提取当前知乎回答" : "当前页面正文"}</small>
            </span>
          </button>
        </div>
      </div>
    `);

    for (const button of state.shadow.querySelectorAll("[data-capture-mode]")) {
      button.addEventListener("click", () => showPayloadPreview(button.dataset.captureMode));
    }
  }

  async function showPayloadPreview(captureMode) {
    let payload = null;
    try {
      renderBody(`
        <div class="fc-loading">
          <div class="fc-spinner"></div>
          <div>
            <div class="fc-loading-title">正在读取${captureMode === "selection" ? "选中文本" : "当前答案全文"}</div>
            <p>${captureMode === "selection" ? "准备核验预览。" : "会先尝试展开被折叠的知乎正文。"}</p>
          </div>
        </div>
      `);
      payload = await collectPayload(captureMode);
    } catch (error) {
      renderBody(`
        <div class="fc-empty">
          <div class="fc-empty-title">读取文本失败</div>
          <p>${escapeHtml(error?.message || "请刷新页面后重试。")}</p>
        </div>
        <div class="fc-actions">
          <button class="fc-secondary" data-action="back">返回</button>
        </div>
      `);
      state.shadow.querySelector('[data-action="back"]').addEventListener("click", renderCaptureOptions);
      return;
    }
    state.currentPayload = payload;

    if (!payload.text) {
      renderBody(`
        <div class="fc-empty">
          <div class="fc-empty-title">没有找到可核验文本</div>
          <p>${payload.captureMode === "selection" ? "请选择一段文字后再试。" : "没有从当前页面提取到足够正文。"}</p>
        </div>
        <div class="fc-actions">
          <button class="fc-secondary" data-action="back">返回</button>
        </div>
      `);
      state.shadow.querySelector('[data-action="back"]').addEventListener("click", renderCaptureOptions);
      return;
    }

    const escapedPreview = escapeHtml(payload.text.slice(0, 1200));
    renderBody(`
      <div class="fc-section fc-workflow-card">
        <div class="fc-section-head">
          <div>
            <div class="fc-kicker">${captureModeLabel(payload.captureMode)}</div>
            <div class="fc-section-title">待核验文本预览</div>
          </div>
          <span class="fc-mini-pill">${escapeHtml(payload.site)}</span>
        </div>
        <div class="fc-preview">${escapedPreview}${payload.text.length > 1200 ? "..." : ""}</div>
        <div class="fc-meta">${formatTextLength(payload)} · ${escapeHtml(payload.site)}</div>
      </div>
      <div class="fc-actions">
        <button class="fc-secondary" data-action="back">返回</button>
        <button class="fc-primary" data-action="confirm">开始核验</button>
      </div>
    `);

    state.shadow.querySelector('[data-action="confirm"]').addEventListener("click", startCheck);
    state.shadow.querySelector(".fc-drawer-body [data-action='back']").addEventListener("click", renderCaptureOptions);
  }

  async function startCheck() {
    if (!state.currentPayload || state.isChecking) {
      return;
    }

    state.isChecking = true;
    state.currentRequestId = createRequestId();
    setBallBusy(true);
    renderProgressTimeline({
      requestId: state.currentRequestId,
      stage: "prepare",
      status: "active",
      detail: "正在发送文本并初始化核验流程。"
    });

    try {
      const response = await chrome.runtime.sendMessage({
        type: FACTCHECK_MESSAGE.CHECK,
        payload: {
          ...state.currentPayload,
          requestId: state.currentRequestId
        }
      });

      if (!response?.ok) {
        const error = new Error(response?.error?.message || "核验失败，请稍后重试。");
        error.code = response?.error?.code || "UNKNOWN_ERROR";
        throw error;
      }

      renderReport(response.report, response.fromCache);
    } catch (error) {
      renderError(formatErrorMessage(error));
    } finally {
      state.isChecking = false;
      state.currentRequestId = null;
      setBallBusy(false);
    }
  }

  function handleProgress(progress = {}) {
    if (!state.isChecking || !progress.requestId || progress.requestId !== state.currentRequestId) {
      return;
    }
    renderProgressTimeline(progress);
  }

  function renderProgressTimeline(progress = {}) {
    const currentIndex = Math.max(0, CHECK_PROGRESS_STEPS.findIndex((step) => step.id === progress.stage));
    const completedCount = CHECK_PROGRESS_STEPS.filter((step, index) =>
      index < currentIndex || (index === currentIndex && progress.status === "completed")
    ).length;
    const statusLine = progress.detail || CHECK_PROGRESS_STEPS[currentIndex]?.detail || "正在核验事实主张。";
    const stepsHtml = CHECK_PROGRESS_STEPS.map((step, index) => {
      const stepState = resolveProgressStepState(index, currentIndex, progress.status);
      const detail = index === currentIndex ? statusLine : step.detail;
      return `
        <div class="fc-thought-step is-${stepState}" style="--step-index:${index}">
          <div class="fc-thought-rail">
            <span class="fc-thought-dot" aria-hidden="true"></span>
          </div>
          <div class="fc-thought-copy">
            <div class="fc-thought-title">${escapeHtml(step.title)}</div>
            <p>${escapeHtml(detail)}</p>
          </div>
        </div>
      `;
    }).join("");

    renderBody(`
      <section class="fc-thinking fc-workflow-card" aria-live="polite">
        <div class="fc-thinking-head">
          <div>
            <div class="fc-kicker">思考</div>
            <div class="fc-loading-title">正在核验事实主张</div>
            <p>${escapeHtml(statusLine)}</p>
          </div>
          <div class="fc-progress-count">${completedCount}/${CHECK_PROGRESS_STEPS.length}</div>
        </div>
        <div class="fc-thought-list">${stepsHtml}</div>
      </section>
    `);
  }

  function resolveProgressStepState(index, currentIndex, status) {
    if (index < currentIndex || (index === currentIndex && status === "completed")) {
      return "complete";
    }
    if (index === currentIndex) {
      return status === "failed" ? "error" : "active";
    }
    return "pending";
  }

  function renderReport(report, fromCache) {
    const sourceMap = new Map((report.sources || []).map((source) => [source.id, source]));
    const claimHtml = (report.claims || [])
      .map((claim) => {
        const evidenceSources = (claim.evidenceIds || [])
          .map((id) => sourceMap.get(id))
          .filter(Boolean);
        const evidenceHtml = (claim.evidenceIds || [])
          .map((id) => sourceMap.get(id))
          .filter(Boolean)
          .map((source) => source.url ? `
            <a class="fc-source" href="${escapeAttr(source.url)}" target="_blank" rel="noreferrer">
              <span>${escapeHtml(source.title || source.url)}</span>
              <small>${escapeHtml(source.publisher || source.reliabilityHint || "source")}</small>
            </a>
          ` : `
            <div class="fc-source">
              <span>${escapeHtml(source.title || source.publisher || "本地证据")}</span>
              <small>${escapeHtml(source.snippet || source.publisher || source.reliabilityHint || "source")}</small>
            </div>
          `)
          .join("");
        const explanation = humanizeEvidenceIds(claim.explanation || "暂无解释。", evidenceSources);
        const queryHtml = (claim.searchQueries || [])
          .map((query) => `<span class="fc-query">${escapeHtml(query)}</span>`)
          .join("");

        return `
          <article class="fc-claim">
            <div class="fc-claim-top">
              <span class="fc-badge ${verdictClass(claim.verdict)}">${verdictLabel(claim.verdict)}</span>
              <span class="fc-confidence">${Math.round((claim.confidence || 0) * 100)}%</span>
            </div>
            <div class="fc-claim-text">${escapeHtml(claim.originalText || claim.normalizedClaim || "")}</div>
            ${queryHtml ? `<div class="fc-query-list">${queryHtml}</div>` : ""}
            <p>${escapeHtml(explanation)}</p>
            ${evidenceHtml ? `<div class="fc-sources">${evidenceHtml}</div>` : `<div class="fc-no-source">暂无足够外部证据。</div>`}
          </article>
        `;
      })
      .join("");

    const caveats = (report.summary?.caveats || [])
      .map((item) => `<li>${escapeHtml(item)}</li>`)
      .join("");
    const checkedCount = (report.claims || []).length;
    const sourceCount = (report.sources || []).length;
    const webSearchCount = Number.isFinite(Number(report.evidenceStats?.webSearchCount))
      ? Number(report.evidenceStats.webSearchCount)
      : 0;

    renderBody(`
      <div class="fc-summary">
        <div class="fc-summary-top">
          <span class="fc-badge ${verdictClass(report.summary?.verdict)}">${verdictLabel(report.summary?.verdict)}</span>
          <span class="fc-mini-pill">${sourceCount} 个来源</span>
        </div>
        <h2>${escapeHtml(report.summary?.oneSentence || "已完成核验。")}</h2>
        <div class="fc-metric-row">
          <span>置信度 ${Math.round((report.summary?.confidence || 0) * 100)}%</span>
          <span>网络搜索 ${webSearchCount} 次</span>
          <span>${checkedCount} 条事实</span>
          <span>${escapeHtml(modelLabel(report.model))}${fromCache ? " · 本地缓存" : ""}</span>
        </div>
      </div>
      ${caveats ? `<ul class="fc-caveats">${caveats}</ul>` : ""}
      <div class="fc-claims">${claimHtml || `<div class="fc-empty"><div class="fc-empty-title">没有识别到事实主张</div><p>这段内容可能主要是观点或情绪表达。</p></div>`}</div>
      <div class="fc-actions">
        <button class="fc-secondary" data-action="retry">重新核验</button>
        <button class="fc-primary" data-action="copy">复制报告</button>
      </div>
    `);

    state.shadow.querySelector('[data-action="retry"]').addEventListener("click", startCheck);
    state.shadow.querySelector('[data-action="copy"]').addEventListener("click", () => copyReport(report));
  }

  async function copyReport(report) {
    const sourceMap = new Map((report.sources || []).map((source) => [source.id, source]));
    const lines = [
      `结论：${verdictLabel(report.summary?.verdict)}`,
      report.summary?.oneSentence || "",
      "",
      ...(report.claims || []).map((claim, index) => {
        const evidenceSources = (claim.evidenceIds || [])
          .map((id) => sourceMap.get(id))
          .filter(Boolean);
        const explanation = humanizeEvidenceIds(claim.explanation, evidenceSources);
        return `${index + 1}. ${claim.originalText}\n   ${verdictLabel(claim.verdict)}：${explanation}`;
      })
    ];
    await navigator.clipboard.writeText(lines.join("\n"));
    showToast("报告已复制");
  }

  function renderError(message) {
    renderBody(`
      <div class="fc-empty">
        <div class="fc-empty-title">核验失败</div>
        <p>${escapeHtml(message)}</p>
      </div>
      <div class="fc-actions">
        <button class="fc-secondary" data-action="close">关闭</button>
        <button class="fc-primary" data-action="retry">重试</button>
      </div>
    `);
    state.shadow.querySelector('[data-action="retry"]').addEventListener("click", startCheck);
    state.shadow.querySelector(".fc-drawer-body [data-action='close']").addEventListener("click", closeDrawer);
  }

  function formatErrorMessage(error) {
    const rawMessage = error?.message || String(error || "");
    const code = error?.code || "";
    if (/Receiving end does not exist/i.test(rawMessage)) {
      return "扩展后台脚本未响应。请在扩展管理页重新加载插件，并刷新当前网页后重试。";
    }
    if (/Failed to fetch|NetworkError|无法连接|Load failed/i.test(rawMessage)) {
      return "无法连接模型或搜索接口。请检查扩展设置里的 API Key、Base URL、Brave Search Key，以及浏览器网络代理。";
    }
    if (code) {
      return `${rawMessage}（${code}）`;
    }
    return rawMessage || "核验失败，请稍后重试。";
  }

  async function collectPayload(captureMode = "answer") {
    const selectedText = normalizeText(String(window.getSelection?.() || ""));
    const resolvedMode = captureMode === "selection" ? "selection" : "answer";
    const extracted = resolvedMode === "selection" ? selectedText : await extractCurrentAnswerText();
    const sourceText = normalizeText(extracted);
    const text = sourceText.slice(0, MAX_TEXT_CHARS);

    return {
      pageTitle: document.title || "",
      pageUrl: sanitizeUrl(location.href),
      site,
      text,
      locale: navigator.language || "zh-CN",
      mode: "balanced",
      captureMode: resolvedMode,
      sourceTextLength: sourceText.length,
      truncated: sourceText.length > text.length
    };
  }

  function captureModeLabel(captureMode) {
    return captureMode === "selection" ? "选中文本" : "当前答案全文";
  }

  function formatTextLength(payload) {
    if (payload.truncated) {
      return `${payload.text.length} / ${payload.sourceTextLength} 字符，已截取前 ${payload.text.length} 字符`;
    }
    return `${payload.text.length} 字符`;
  }

  function extractPageText() {
    if (site === "zhihu") {
      return extractBySelectors([
        "h1.QuestionHeader-title",
        ".QuestionHeader-detail",
        ".QuestionAnswer-content",
        ".RichContent-inner",
        ".Post-RichTextContainer",
        ".ContentItem-content",
        ".ztext"
      ]);
    }

    if (site === "weixin") {
      return extractBySelectors([
        "#activity-name",
        "#js_name",
        "#publish_time",
        "#js_content"
      ]);
    }

    return extractReadableText();
  }

  async function extractCurrentAnswerText() {
    if (site !== "zhihu") {
      return extractPageText();
    }

    const parts = [
      readFirstVisibleText("h1.QuestionHeader-title"),
      readFirstVisibleText(".QuestionHeader-detail")
    ].filter(Boolean);
    const answer = findCurrentZhihuAnswer();
    if (answer) {
      await expandZhihuAnswer(answer);
    }
    const answerText = answer ? extractAnswerBodyText(answer, [
      ".QuestionAnswer-content",
      ".RichContent-inner .ztext",
      ".RichContent-inner",
      ".Post-RichTextContainer",
      ".ContentItem-content",
      ".ztext"
    ]) : "";

    if (answerText) {
      parts.push(answerText);
    }

    return parts.join("\n\n") || extractPageText();
  }

  function findCurrentZhihuAnswer() {
    const answerId = location.pathname.match(/\/answer\/(\d+)/)?.[1];
    if (answerId) {
      const answerSelectors = [
        `[data-answer-id="${answerId}"]`,
        `[data-zop*="${answerId}"]`,
        `[name="${answerId}"]`,
        `a[href*="/answer/${answerId}"]`,
        `meta[itemprop="url"][content*="/answer/${answerId}"]`
      ];
      for (const selector of answerSelectors) {
        const node = document.querySelector(selector);
        const answer = closestAnswerContainer(node);
        if (answer) {
          return answer;
        }
      }
    }

    const selectedAnswer = closestAnswerContainer(getSelectionRoot());
    if (selectedAnswer) {
      return selectedAnswer;
    }

    return Array.from(document.querySelectorAll(".AnswerItem, [data-za-detail-view-element_name='QuestionAnswer'], .QuestionAnswer-content, .ContentItem, article"))
      .filter(isVisible)
      .map((node) => ({
        node,
        textLength: normalizeText(node.innerText || node.textContent || "").length
      }))
      .filter((item) => item.textLength > 120)
      .sort((a, b) => b.textLength - a.textLength)[0]?.node || null;
  }

  function closestAnswerContainer(node) {
    const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    if (!element) {
      return null;
    }
    for (const selector of [".AnswerItem", "[data-za-detail-view-element_name='QuestionAnswer']", ".ContentItem", "article", ".QuestionAnswer-content"]) {
      const container = element.closest(selector);
      if (container) {
        return container;
      }
    }
    return null;
  }

  function getSelectionRoot() {
    const selection = window.getSelection?.();
    if (!selection?.rangeCount) {
      return null;
    }
    const root = selection.getRangeAt(0).commonAncestorContainer;
    return root.nodeType === Node.ELEMENT_NODE ? root : root.parentElement;
  }

  function readFirstVisibleText(selector, root = document) {
    for (const node of root.querySelectorAll(selector)) {
      if (isVisible(node)) {
        const text = normalizeText(node.innerText || node.textContent || "");
        if (text.length > 4) {
          return text;
        }
      }
    }
    return "";
  }

  async function expandZhihuAnswer(answer) {
    const beforeLength = readElementText(answer).length;
    const clicked = clickZhihuExpandControls(answer);
    if (!clicked) {
      return;
    }

    for (let attempt = 0; attempt < 12; attempt += 1) {
      await delay(150);
      const currentLength = readElementText(answer).length;
      if (currentLength > beforeLength + 80 || !findZhihuExpandControls(answer).length) {
        return;
      }
    }
  }

  function clickZhihuExpandControls(answer) {
    const controls = findZhihuExpandControls(answer);
    let clicked = 0;
    for (const control of controls.slice(0, 3)) {
      try {
        control.click();
        clicked += 1;
      } catch {
        // Ignore blocked synthetic clicks and continue with any other visible control.
      }
    }
    return clicked > 0;
  }

  function findZhihuExpandControls(root) {
    const candidates = Array.from(root.querySelectorAll("button, [role='button'], .ContentItem-more, .RichContent-moreButton"));
    return candidates.filter((node) => {
      if (!isVisible(node) || node.disabled) {
        return false;
      }
      const text = normalizeText(node.innerText || node.textContent || node.getAttribute("aria-label") || "");
      return /阅读全文|展开阅读全文|显示全部|展开全部|展开|Read more/i.test(text) ||
        node.classList.contains("ContentItem-more") ||
        node.classList.contains("RichContent-moreButton");
    });
  }

  function extractAnswerBodyText(root, selectors) {
    const bodyNodes = Array.from(root.querySelectorAll(selectors.join(",")));
    const nodes = bodyNodes.length ? bodyNodes : [root];
    return nodes
      .filter((node) => isVisible(node) || readElementText(node).length > 20)
      .map(readElementText)
      .filter((text) => text.length > 20)
      .sort((a, b) => b.length - a.length)[0] || "";
  }

  function readElementText(node) {
    return normalizeText(node?.innerText || node?.textContent || "");
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function extractBySelectors(selectors) {
    const seen = new Set();
    const parts = [];

    for (const selector of selectors) {
      for (const node of document.querySelectorAll(selector)) {
        if (seen.has(node) || !isVisible(node)) {
          continue;
        }
        seen.add(node);
        const text = normalizeText(node.innerText || node.textContent || "");
        if (text.length > 20) {
          parts.push(text);
        }
      }
    }

    return parts.join("\n\n") || extractReadableText();
  }

  function extractReadableText() {
    const candidates = Array.from(document.querySelectorAll("article, main, [role='main'], section, .content, .article, .post"))
      .filter(isVisible)
      .map((node) => ({
        node,
        text: normalizeText(node.innerText || node.textContent || "")
      }))
      .filter((item) => item.text.length > 120)
      .sort((a, b) => b.text.length - a.text.length);

    if (candidates[0]) {
      return candidates[0].text;
    }

    return extractViewportText();
  }

  function extractViewportText() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const text = normalizeText(node.nodeValue || "");
        if (text.length < 12) {
          return NodeFilter.FILTER_REJECT;
        }
        const parent = node.parentElement;
        if (!parent || !isVisible(parent) || isInputLike(parent)) {
          return NodeFilter.FILTER_REJECT;
        }
        const rect = parent.getBoundingClientRect();
        const inViewport = rect.bottom >= 0 && rect.top <= window.innerHeight;
        return inViewport ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });

    const parts = [];
    while (walker.nextNode() && parts.join("").length < MAX_TEXT_CHARS) {
      parts.push(walker.currentNode.nodeValue);
    }

    return normalizeText(parts.join("\n"));
  }

  function isVisible(node) {
    const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!element) {
      return false;
    }
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
      return false;
    }
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function isInputLike(element) {
    const tagName = element.tagName?.toLowerCase();
    return ["input", "textarea", "select"].includes(tagName) || element.isContentEditable;
  }

  function detectSite(hostname) {
    if (hostname.endsWith("zhihu.com")) {
      return "zhihu";
    }
    if (hostname === "mp.weixin.qq.com") {
      return "weixin";
    }
    if (hostname.endsWith("weibo.com")) {
      return "weibo";
    }
    if (hostname === "x.com" || hostname.endsWith(".x.com")) {
      return "x";
    }
    if (hostname.endsWith("medium.com")) {
      return "medium";
    }
    return "generic";
  }

  function isEnabledForSite(currentSite, settings) {
    return Boolean(settings.enabledSites?.[currentSite] || settings.enabledSites?.generic);
  }

  function openDrawer() {
    state.shadow.querySelector(".fc-drawer").classList.add("is-open");
  }

  function closeDrawer() {
    state.shadow.querySelector(".fc-drawer").classList.remove("is-open");
  }

  function renderBody(html) {
    state.shadow.querySelector(".fc-drawer-body").innerHTML = html;
  }

  function setBallBusy(isBusy) {
    state.shadow.querySelector(".fc-ball").classList.toggle("is-busy", isBusy);
  }

  function showToast(message) {
    const toast = state.shadow.querySelector(".fc-toast");
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => {
      toast.hidden = true;
    }, 1800);
  }

  function enableDrag(ball) {
    let drag = null;
    let suppressNextClick = false;

    ball.addEventListener("click", (event) => {
      if (suppressNextClick) {
        event.preventDefault();
        event.stopImmediatePropagation();
        suppressNextClick = false;
      }
    });

    ball.addEventListener("pointerdown", (event) => {
      drag = {
        pointerId: event.pointerId,
        offsetX: event.clientX - ball.getBoundingClientRect().left,
        offsetY: event.clientY - ball.getBoundingClientRect().top,
        moved: false
      };
      ball.setPointerCapture(event.pointerId);
    });

    ball.addEventListener("pointermove", (event) => {
      if (!drag || drag.pointerId !== event.pointerId) {
        return;
      }
      drag.moved = true;
      const left = clamp(event.clientX - drag.offsetX, 8, window.innerWidth - 60);
      const top = clamp(event.clientY - drag.offsetY, 8, window.innerHeight - 60);
      ball.style.left = `${left}px`;
      ball.style.top = `${top}px`;
      ball.style.right = "auto";
      ball.style.bottom = "auto";
    });

    ball.addEventListener("pointerup", async (event) => {
      if (!drag || drag.pointerId !== event.pointerId) {
        return;
      }
      const rect = ball.getBoundingClientRect();
      suppressNextClick = drag.moved;
      drag = null;
      setTimeout(() => {
        suppressNextClick = false;
      }, 0);
      await chrome.storage.local.set({
        factcheckSettings: {
          ...state.settings,
          ballPosition: {
            left: Math.round(rect.left),
            top: Math.round(rect.top)
          }
        }
      });
    });
  }

  function applyBallPosition(ball, position) {
    if (position && Number.isFinite(position.left) && Number.isFinite(position.top)) {
      ball.style.left = `${clamp(position.left, 8, window.innerWidth - 60)}px`;
      ball.style.top = `${clamp(position.top, 8, window.innerHeight - 60)}px`;
      return;
    }
    ball.style.right = "20px";
    ball.style.bottom = "88px";
  }

  function normalizeText(value) {
    return String(value || "")
      .replace(/[\u200b-\u200f\u202a-\u202e]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function sanitizeUrl(value) {
    try {
      const url = new URL(value);
      for (const key of [...url.searchParams.keys()]) {
        if (/^(utm_|spm|fbclid|gclid|from|share_)/i.test(key)) {
          url.searchParams.delete(key);
        }
      }
      return url.toString();
    } catch {
      return value;
    }
  }

  function verdictLabel(verdict) {
    return {
      true: "属实",
      mostly_true: "基本属实",
      mixed: "部分属实",
      uncertain: "无法确认",
      mostly_false: "基本不实",
      false: "不实",
      not_checkable: "不适合核验"
    }[verdict] || "无法确认";
  }

  function verdictClass(verdict) {
    return {
      true: "is-true",
      mostly_true: "is-true",
      mixed: "is-mixed",
      uncertain: "is-uncertain",
      mostly_false: "is-false",
      false: "is-false",
      not_checkable: "is-neutral"
    }[verdict] || "is-uncertain";
  }

  function modelLabel(model = {}) {
    if (model.provider === "openai-compatible") {
      return `OpenAI API${model.model ? ` · ${model.model}` : ""}`;
    }
    if (model.provider === "openai-compatible-fallback") {
      return "LLM 降级报告";
    }
    return model.provider || "未知模型";
  }

  function humanizeEvidenceIds(text, sources = []) {
    const sourceLabels = sources.map(formatSourceReference).filter(Boolean);
    let sourceIndex = 0;
    return String(text || "暂无解释。")
      .replace(/\bsrc_[a-z0-9]+\b/gi, () => {
        const label = sourceLabels[sourceIndex] || "上述来源";
        sourceIndex += 1;
        return label;
      })
      .replace(/(?:证据\s*)?(上述来源)(?:\s*[、,，]\s*\1)+/g, "$1")
      .replace(/\s+([，。；：、])/g, "$1");
  }

  function formatSourceReference(source = {}) {
    const title = normalizeText(source.title || "");
    if (title) {
      return `《${truncateText(title, 42)}》`;
    }
    if (source.publisher) {
      return source.publisher;
    }
    return source.reliabilityHint || "";
  }

  function truncateText(value, maxLength) {
    const text = String(value || "");
    if (text.length <= maxLength) {
      return text;
    }
    return `${text.slice(0, maxLength - 1)}…`;
  }

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function escapeAttr(value) {
    return escapeHtml(value).replace(/`/g, "&#096;");
  }

  function createRequestId() {
    return crypto.randomUUID?.() || `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
  }

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  function styles() {
    return `
      :host, * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
      .fc-ball {
        position: fixed;
        width: 52px;
        height: 52px;
        border: 0;
        border-radius: 50%;
        pointer-events: auto;
        cursor: grab;
        color: #fff;
        background: #145c56;
        box-shadow: 0 10px 26px rgba(0,0,0,.22);
        display: grid;
        place-items: center;
        transition: transform .16s ease, background .16s ease;
      }
      .fc-ball:hover { transform: translateY(-1px); background: #0f6d64; }
      .fc-ball:active { cursor: grabbing; }
      .fc-ball.is-busy { background: #6b5b00; }
      .fc-ball-icon {
        width: 24px;
        height: 24px;
        border: 2px solid currentColor;
        border-radius: 50%;
        display: grid;
        place-items: center;
        font-weight: 800;
        line-height: 1;
      }
      .fc-drawer {
        position: fixed;
        top: 0;
        right: 0;
        width: min(500px, calc(100vw - 24px));
        height: 100vh;
        pointer-events: auto;
        background: #fbfcfb;
        color: #17211f;
        border-left: 1px solid #d9e0dc;
        box-shadow: -12px 0 32px rgba(0,0,0,.18);
        transform: translateX(105%);
        transition: transform .2s ease;
        display: flex;
        flex-direction: column;
      }
      .fc-drawer.is-open { transform: translateX(0); }
      .fc-drawer-header {
        min-height: 72px;
        padding: 14px 16px;
        border-bottom: 1px solid #dfe6e2;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .fc-title { font-size: 16px; font-weight: 750; }
      .fc-subtitle { margin-top: 3px; color: #62716c; font-size: 12px; }
      .fc-icon-btn {
        width: 34px;
        height: 34px;
        border-radius: 50%;
        border: 1px solid #ccd6d1;
        background: #fff;
        cursor: pointer;
      }
      .fc-drawer-body { padding: 16px; overflow: auto; flex: 1; }
      .fc-section, .fc-summary, .fc-claim, .fc-empty {
        border: 1px solid #dfe6e2;
        border-radius: 8px;
        background: #fff;
        padding: 14px;
        margin-bottom: 12px;
      }
      .fc-kicker, .fc-meta { color: #64736e; font-size: 12px; }
      .fc-preview {
        margin: 10px 0;
        max-height: 260px;
        overflow: auto;
        white-space: pre-wrap;
        line-height: 1.65;
        font-size: 14px;
      }
      .fc-choice-list { display: grid; gap: 10px; margin-top: 12px; }
      .fc-choice {
        width: 100%;
        min-height: 62px;
        border: 1px solid #cbd8d3;
        border-radius: 8px;
        background: #fff;
        color: #182522;
        padding: 10px 12px;
        cursor: pointer;
        display: grid;
        gap: 4px;
        text-align: left;
      }
      .fc-choice:hover:not(:disabled) { border-color: #145c56; background: #f5faf8; }
      .fc-choice:disabled { cursor: not-allowed; color: #87938f; background: #f3f6f4; }
      .fc-choice span { font-weight: 750; font-size: 14px; }
      .fc-choice small { color: #64736e; line-height: 1.35; }
      .fc-choice:disabled small { color: #8a9692; }
      .fc-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 14px; }
      .fc-primary, .fc-secondary {
        min-height: 36px;
        padding: 0 14px;
        border-radius: 7px;
        cursor: pointer;
        font-weight: 650;
      }
      .fc-primary { border: 1px solid #145c56; background: #145c56; color: #fff; }
      .fc-secondary { border: 1px solid #cbd5d0; background: #fff; color: #22302d; }
      .fc-loading { display: flex; gap: 12px; align-items: center; padding: 18px 4px; }
      .fc-spinner {
        width: 26px;
        height: 26px;
        border-radius: 50%;
        border: 3px solid #dce5e1;
        border-top-color: #145c56;
        animation: fc-spin .9s linear infinite;
      }
      @keyframes fc-spin { to { transform: rotate(360deg); } }
      .fc-loading-title { font-weight: 750; }
      .fc-thinking {
        padding: 2px 0 8px;
      }
      .fc-thinking-head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 14px;
        margin-bottom: 16px;
      }
      .fc-thinking-head p {
        margin: 6px 0 0;
        color: #54615d;
        line-height: 1.55;
        font-size: 13px;
      }
      .fc-progress-count {
        min-width: 44px;
        min-height: 28px;
        border: 1px solid #d8e2de;
        border-radius: 999px;
        display: inline-grid;
        place-items: center;
        color: #43524e;
        background: #fff;
        font-size: 12px;
        font-weight: 750;
      }
      .fc-thought-list {
        display: grid;
      }
      .fc-thought-step {
        display: grid;
        grid-template-columns: 30px minmax(0, 1fr);
        min-height: 72px;
        position: relative;
      }
      .fc-thought-step:last-child {
        min-height: 36px;
      }
      .fc-thought-rail {
        position: relative;
        display: flex;
        justify-content: center;
      }
      .fc-thought-step:not(:last-child) .fc-thought-rail::after {
        content: "";
        position: absolute;
        top: 24px;
        bottom: 8px;
        width: 1px;
        background: #cfd9d5;
        transform: scaleY(0);
        transform-origin: top;
      }
      .fc-thought-step.is-complete:not(:last-child) .fc-thought-rail::after {
        animation: fc-grow-line .28s ease forwards;
      }
      .fc-thought-dot {
        width: 18px;
        height: 18px;
        border: 2px solid #c2ccc7;
        border-radius: 50%;
        background: #fbfcfb;
        display: grid;
        place-items: center;
        margin-top: 2px;
        position: relative;
        z-index: 1;
        transition: border-color .18s ease, background .18s ease, transform .18s ease;
      }
      .fc-thought-step.is-pending .fc-thought-dot::before {
        content: "";
        width: 5px;
        height: 5px;
        border-radius: 50%;
        background: #a4afaa;
      }
      .fc-thought-step.is-active .fc-thought-dot {
        border-color: #145c56;
      }
      .fc-thought-step.is-active .fc-thought-dot::before {
        content: "";
        width: 10px;
        height: 10px;
        border: 2px solid #145c56;
        border-top-color: transparent;
        border-radius: 50%;
        animation: fc-spin .8s linear infinite;
      }
      .fc-thought-step.is-complete .fc-thought-dot {
        border-color: #145c56;
        background: #145c56;
        color: #fff;
        transform: scale(1.02);
      }
      .fc-thought-step.is-complete .fc-thought-dot::before {
        content: "";
        width: 8px;
        height: 5px;
        border-left: 2px solid currentColor;
        border-bottom: 2px solid currentColor;
        transform: rotate(-45deg) translate(1px, -1px);
      }
      .fc-thought-step.is-error .fc-thought-dot {
        border-color: #b7352b;
        background: #b7352b;
      }
      .fc-thought-step.is-error .fc-thought-dot::before {
        content: "";
        width: 8px;
        height: 2px;
        background: #fff;
      }
      .fc-thought-copy {
        padding: 0 0 18px 2px;
      }
      .fc-thought-title {
        color: #182522;
        font-weight: 750;
        line-height: 1.35;
      }
      .fc-thought-copy p {
        margin: 5px 0 0;
        color: #5d6c67;
        line-height: 1.5;
        font-size: 13px;
      }
      .fc-thought-step.is-pending .fc-thought-title,
      .fc-thought-step.is-pending .fc-thought-copy p {
        color: #8a9692;
      }
      @keyframes fc-grow-line {
        from { transform: scaleY(0); }
        to { transform: scaleY(1); }
      }
      .fc-summary h2 { font-size: 18px; line-height: 1.35; margin: 10px 0 8px; letter-spacing: 0; }
      .fc-badge {
        display: inline-flex;
        align-items: center;
        min-height: 24px;
        padding: 0 9px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 750;
      }
      .fc-badge.is-true { color: #07543d; background: #d9f3e7; }
      .fc-badge.is-mixed { color: #6a4200; background: #ffe8b8; }
      .fc-badge.is-uncertain, .fc-badge.is-neutral { color: #47525d; background: #edf1f2; }
      .fc-badge.is-false { color: #842018; background: #ffe0dc; }
      .fc-caveats { padding-left: 20px; color: #4c5a56; line-height: 1.55; }
      .fc-claim-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; }
      .fc-confidence { color: #687872; font-size: 12px; }
      .fc-claim-text { font-weight: 700; line-height: 1.5; }
      .fc-claim p, .fc-empty p, .fc-loading p { color: #54615d; line-height: 1.55; margin: 8px 0 0; }
      .fc-sources { display: grid; gap: 8px; margin-top: 12px; }
      .fc-source {
        display: grid;
        gap: 2px;
        color: #104f7c;
        text-decoration: none;
        border: 1px solid #dbe6ee;
        border-radius: 7px;
        padding: 8px 10px;
        background: #f8fbfd;
      }
      .fc-source span { font-size: 13px; line-height: 1.35; }
      .fc-source small { color: #60717a; }
      .fc-query-list { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 9px; }
      .fc-query {
        border: 1px solid #d9e3df;
        border-radius: 999px;
        padding: 3px 8px;
        color: #4f615c;
        background: #f4f7f5;
        font-size: 12px;
      }
      .fc-no-source { margin-top: 10px; color: #6d7775; font-size: 12px; }
      .fc-empty-title { font-size: 16px; font-weight: 750; }
      .fc-toast {
        position: fixed;
        right: 22px;
        bottom: 154px;
        pointer-events: auto;
        padding: 8px 12px;
        border-radius: 7px;
        background: #1e2a27;
        color: #fff;
        box-shadow: 0 8px 22px rgba(0,0,0,.2);
      }
      .fc-brand-line {
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
      }
      .fc-header-mark {
        width: 34px;
        height: 34px;
        border-radius: 8px;
        display: grid;
        place-items: center;
        color: #fff;
        background: #0f766e;
        font-weight: 850;
        box-shadow: 0 8px 18px rgba(15,118,110,.18);
      }
      .fc-drawer {
        width: min(520px, calc(100vw - 20px));
        background: #f6f8f7;
      }
      .fc-drawer-header {
        background: rgba(255,255,255,.92);
        backdrop-filter: blur(10px);
      }
      .fc-icon-btn {
        color: #374842;
        font-size: 20px;
        line-height: 1;
      }
      .fc-icon-btn:hover {
        border-color: #aabcb6;
        background: #f6f9f8;
      }
      .fc-workflow-card {
        box-shadow: 0 1px 0 rgba(23,33,31,.03);
      }
      .fc-section-head,
      .fc-summary-top {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
      }
      .fc-section-title {
        margin-top: 3px;
        color: #17211f;
        font-size: 16px;
        font-weight: 760;
        line-height: 1.35;
      }
      .fc-mini-pill {
        min-height: 24px;
        display: inline-flex;
        align-items: center;
        padding: 0 8px;
        border: 1px solid #d9e3df;
        border-radius: 999px;
        color: #43524e;
        background: #f8fbfa;
        font-size: 12px;
        font-weight: 700;
        white-space: nowrap;
      }
      .fc-choice {
        grid-template-columns: 34px minmax(0, 1fr);
        align-items: center;
        gap: 10px;
        min-height: 68px;
        border-color: #d5e0dc;
        background: #fbfdfc;
      }
      .fc-choice:hover:not(:disabled) {
        border-color: #0f766e;
        background: #f0faf7;
      }
      .fc-choice-icon {
        width: 34px;
        height: 34px;
        border-radius: 7px;
        display: grid;
        place-items: center;
        color: #0f5f58;
        background: #e1f3ef;
        font-size: 13px;
        font-weight: 850;
      }
      .fc-choice-copy {
        display: grid;
        gap: 4px;
        min-width: 0;
      }
      .fc-choice-copy span {
        font-weight: 760;
        font-size: 14px;
      }
      .fc-preview {
        border: 1px solid #e2e9e6;
        border-radius: 7px;
        background: #fbfdfc;
        padding: 10px;
      }
      .fc-thinking {
        border: 1px solid #dfe6e2;
        border-radius: 8px;
        background: #fff;
        padding: 14px 14px 6px;
      }
      .fc-summary {
        border-color: #cdded9;
        background: #ffffff;
      }
      .fc-summary h2 {
        font-size: 17px;
        margin: 12px 0 10px;
      }
      .fc-metric-row {
        display: flex;
        flex-wrap: wrap;
        gap: 7px;
      }
      .fc-metric-row span {
        min-height: 24px;
        display: inline-flex;
        align-items: center;
        padding: 0 8px;
        border-radius: 999px;
        color: #52615d;
        background: #f1f5f3;
        font-size: 12px;
      }
      .fc-caveats {
        border: 1px solid #eadfcb;
        border-radius: 8px;
        background: #fffaf0;
        padding: 10px 12px 10px 28px;
        margin: 0 0 12px;
      }
      .fc-claim {
        border-color: #d8e2de;
        box-shadow: 0 1px 0 rgba(23,33,31,.03);
      }
      .fc-claim-text {
        font-size: 14px;
      }
      .fc-source:hover {
        border-color: #b9d7ea;
        background: #f1f8fc;
      }
      .fc-actions {
        position: sticky;
        bottom: -16px;
        padding: 12px 0 2px;
        background: linear-gradient(to bottom, rgba(246,248,247,0), #f6f8f7 32%);
      }
      .fc-primary:hover {
        background: #115e59;
        border-color: #115e59;
      }
      .fc-secondary:hover {
        border-color: #aebfba;
        background: #f9fbfa;
      }
      @media (max-width: 680px) {
        .fc-drawer {
          top: auto;
          bottom: 0;
          width: 100vw;
          height: min(82vh, 720px);
          border-left: 0;
          border-top: 1px solid #d9e0dc;
          transform: translateY(105%);
        }
        .fc-drawer.is-open { transform: translateY(0); }
        .fc-actions {
          bottom: 0;
        }
      }
    `;
  }
})();
