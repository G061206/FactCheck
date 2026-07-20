(() => {
  const ANSWER_ITEM_SELECTOR = [
    ".AnswerItem",
    "[data-za-detail-view-element_name='QuestionAnswer']",
    `[data-zop*='"type":"answer"']`,
    ".QuestionAnswer-content"
  ].join(",");
  const EXPAND_CONTROL_SELECTOR = [
    ".ContentItem-more",
    ".ContentItem-expandButton",
    ".RichContent-moreButton",
    "button",
    "[role='button']"
  ].join(",");
  const COMMENT_SELECTOR = [
    ".CommentItem",
    ".NestComment",
    ".Comments-container",
    ".CommentList",
    "[data-za-detail-view-element_name='Comment']"
  ].join(",");

  function captureCurrentAnswer() {
    return createAnswerReference(findCurrentAnswer());
  }

  async function extractCurrentAnswer(reference = null) {
    let item = resolveAnswerReference(reference) || findCurrentAnswer();
    if (!item) {
      return {
        text: "",
        reference: null
      };
    }

    const stableReference = mergeAnswerReferences(reference, createAnswerReference(item));
    item = await ensureAnswerExpanded(item, stableReference);
    const richText = findPrimaryRichText(item);

    return {
      text: readCompleteText(richText),
      reference: mergeAnswerReferences(stableReference, createAnswerReference(item))
    };
  }

  function findCurrentAnswer() {
    const pathAnswerId = location.pathname.match(/\/answer\/(\d+)/)?.[1];
    if (pathAnswerId) {
      const pathAnswer = findAnswerById(pathAnswerId);
      if (pathAnswer) {
        return pathAnswer;
      }
    }

    const selection = window.getSelection?.();
    if (selection?.rangeCount) {
      const root = selection.getRangeAt(0).commonAncestorContainer;
      const selectedAnswer = closestAnswerItem(root);
      if (selectedAnswer) {
        return selectedAnswer;
      }
    }

    const candidates = listAnswerItems()
      .filter(isVisible)
      .map((node) => ({
        node,
        rect: node.getBoundingClientRect()
      }));
    return chooseCurrentCandidate(candidates, Math.max(window.innerHeight || 0, 1));
  }

  function listAnswerItems() {
    const seen = new Set();
    const answers = [];

    for (const node of document.querySelectorAll(ANSWER_ITEM_SELECTOR)) {
      const answer = closestAnswerItem(node);
      if (!answer || seen.has(answer) || isNonAnswerItem(answer)) {
        continue;
      }
      seen.add(answer);
      if (readCompleteText(answer).length > 40) {
        answers.push(answer);
      }
    }

    return answers;
  }

  function closestAnswerItem(node) {
    const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    if (!element) {
      return null;
    }
    for (const selector of [
      ".AnswerItem",
      "[data-za-detail-view-element_name='QuestionAnswer']",
      ".ContentItem",
      ".List-item",
      ".QuestionAnswer-content"
    ]) {
      const item = element.closest(selector);
      if (item && !isNonAnswerItem(item)) {
        return item;
      }
    }
    return null;
  }

  function isNonAnswerItem(item) {
    if (item.matches?.(".ArticleItem, .PinItem") || item.closest?.(COMMENT_SELECTOR)) {
      return true;
    }
    const dataZop = readDataZop(item);
    return Boolean(dataZop?.type && dataZop.type !== "answer");
  }

  function chooseCurrentCandidate(candidates, viewportHeight) {
    const viewportAnchor = viewportHeight * 0.42;
    return candidates
      .map((candidate) => ({
        ...candidate,
        score: scoreCandidateRect(candidate.rect, viewportHeight, viewportAnchor)
      }))
      .sort((a, b) => b.score - a.score)[0]?.node || null;
  }

  function scoreCandidateRect(rect, viewportHeight, viewportAnchor = viewportHeight * 0.42) {
    const intersection = Math.max(0, Math.min(rect.bottom, viewportHeight) - Math.max(rect.top, 0));
    const containsAnchor = rect.top <= viewportAnchor && rect.bottom >= viewportAnchor;
    const distance = containsAnchor
      ? 0
      : Math.min(Math.abs(rect.top - viewportAnchor), Math.abs(rect.bottom - viewportAnchor));
    return (containsAnchor ? 2_000_000 : 0) +
      (intersection > 0 ? 1_000_000 : 0) +
      intersection * 100 -
      distance;
  }

  function createAnswerReference(item) {
    if (!item) {
      return null;
    }
    return {
      node: item,
      answerId: getAnswerId(item),
      index: listAnswerItems().indexOf(item)
    };
  }

  function mergeAnswerReferences(primary, secondary) {
    if (!primary) {
      return secondary;
    }
    if (!secondary) {
      return primary;
    }
    return {
      node: secondary.node || primary.node,
      answerId: secondary.answerId || primary.answerId,
      index: secondary.index >= 0 ? secondary.index : primary.index
    };
  }

  function resolveAnswerReference(reference) {
    if (!reference) {
      return null;
    }
    if (reference.node?.isConnected) {
      return reference.node;
    }
    if (reference.answerId) {
      const answer = findAnswerById(reference.answerId);
      if (answer) {
        return answer;
      }
    }
    return reference.index >= 0 ? listAnswerItems()[reference.index] || null : null;
  }

  function findAnswerById(answerId) {
    const escapedId = escapeSelectorAttribute(answerId);
    for (const selector of [
      `[data-answer-id="${escapedId}"]`,
      `[data-zop*="${escapedId}"]`,
      `[name="${escapedId}"]`,
      `a[href*="/answer/${escapedId}"]`,
      `meta[itemprop="url"][content*="/answer/${escapedId}"]`
    ]) {
      const answer = closestAnswerItem(document.querySelector(selector));
      if (answer) {
        return answer;
      }
    }
    return null;
  }

  function getAnswerId(item) {
    const answerIdNode = item.matches?.("[data-answer-id]")
      ? item
      : item.querySelector?.("[data-answer-id]");
    const directId = answerIdNode?.getAttribute("data-answer-id");
    if (directId) {
      return directId;
    }

    const dataZop = readDataZop(item);
    if (dataZop?.type === "answer" && dataZop.itemId) {
      return String(dataZop.itemId);
    }

    const answerLink = item.querySelector?.('a[href*="/answer/"]');
    return answerLink?.getAttribute("href")?.match(/\/answer\/(\d+)/)?.[1] || "";
  }

  function readDataZop(item) {
    const node = item.matches?.("[data-zop]") ? item : item.querySelector?.("[data-zop]");
    const value = node?.getAttribute("data-zop");
    if (!value) {
      return null;
    }
    try {
      return JSON.parse(value);
    } catch {
      const itemId = value.match(/"itemId"\s*:\s*"?(?<id>\d+)/)?.groups?.id;
      const type = value.match(/"type"\s*:\s*"(?<type>[^"]+)/)?.groups?.type;
      return itemId || type ? { itemId, type } : null;
    }
  }

  async function ensureAnswerExpanded(initialItem, reference) {
    let item = initialItem;

    for (let round = 0; round < 3; round += 1) {
      item = resolveAnswerReference(reference) || item;
      const control = findExpandControl(item);
      if (!control) {
        break;
      }

      const beforeRichText = findPrimaryRichText(item);
      const beforeLength = readCompleteText(beforeRichText).length;
      try {
        control.click();
      } catch {
        break;
      }
      item = await waitForExpandedContent(reference, item, beforeLength);
    }

    return resolveAnswerReference(reference) || item;
  }

  function findExpandControl(item) {
    return Array.from(item.querySelectorAll(EXPAND_CONTROL_SELECTOR))
      .find((node) => isVisible(node) && !node.disabled && isExpandControl(node)) || null;
  }

  function isExpandControl(node) {
    const text = normalizeText(node.innerText || node.textContent || node.getAttribute?.("aria-label") || "");
    const className = String(node.className || "");
    return isExpandControlDescriptor({ text, className });
  }

  function isExpandControlDescriptor({ text = "", className = "" }) {
    const normalizedText = normalizeText(text);
    if (/收起|折叠|Show less/i.test(normalizedText)) {
      return false;
    }
    if (/展开其他|更多回复|条回复|评论/i.test(normalizedText)) {
      return false;
    }
    if (/^(阅读全文|展开阅读全文|显示全部|展开全部|查看全部|继续阅读|展开(?:全文|回答)?|Read more)$/i.test(normalizedText)) {
      return true;
    }
    const knownClass = /\b(ContentItem-more|ContentItem-expandButton|RichContent-moreButton)\b/.test(className);
    return knownClass && (!normalizedText || /全文|更多|more|展开/i.test(normalizedText));
  }

  async function waitForExpandedContent(reference, initialItem, beforeLength) {
    let item = initialItem;
    let bestItem = initialItem;
    let bestLength = beforeLength;
    let previousLength = beforeLength;
    let stableChecks = 0;

    for (let attempt = 0; attempt < 30; attempt += 1) {
      await delay(100);
      item = resolveAnswerReference(reference) || item;
      const currentLength = readCompleteText(findPrimaryRichText(item)).length;
      if (currentLength > bestLength) {
        bestLength = currentLength;
        bestItem = item;
      }
      stableChecks = currentLength === previousLength ? stableChecks + 1 : 0;
      previousLength = currentLength;

      const collapsed = Boolean(findExpandControl(item));
      if (!collapsed && stableChecks >= 2) {
        return currentLength >= bestLength ? item : bestItem;
      }
      if (bestLength > beforeLength + 80 && stableChecks >= 4) {
        return bestItem;
      }
    }

    return bestItem;
  }

  function findPrimaryRichText(item) {
    const candidates = Array.from(item.querySelectorAll(".RichText"))
      .filter((node) => isOwnedRichText(node, item))
      .map((node) => ({
        node,
        score: scoreRichText(node)
      }))
      .sort((a, b) => b.score - a.score);
    return candidates[0]?.node || null;
  }

  function isOwnedRichText(node, item) {
    if (
      node.parentElement?.closest(".RichText") ||
      node.closest(".Editable, [contenteditable='true'], .AuthorInfo, .PinItem-content-originpin") ||
      node.closest(COMMENT_SELECTOR)
    ) {
      return false;
    }
    const owner = closestAnswerItem(node);
    return !owner || owner === item;
  }

  function scoreRichText(node) {
    let priority = 0;
    if (node.closest(".RichContent-inner")) priority += 1_000_000;
    if (node.closest(".RichContent")) priority += 500_000;
    if (node.matches(".ztext.RichText, .RichText.ztext")) priority += 250_000;
    return priority + Math.min(readCompleteText(node).length, 100_000);
  }

  function readCompleteText(node) {
    if (!node) {
      return "";
    }
    const rendered = normalizeText(node.innerText || "");
    const raw = normalizeText(node.textContent || "");
    return raw.length > rendered.length ? raw : rendered;
  }

  function isVisible(node) {
    const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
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

  function normalizeText(value) {
    return String(value || "")
      .replace(/[\u200b-\u200f\u202a-\u202e]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function escapeSelectorAttribute(value) {
    return String(value || "")
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"');
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  globalThis.FactCheckZhihuExtractor = {
    captureCurrentAnswer,
    extractCurrentAnswer,
    testing: {
      chooseCurrentCandidate,
      isExpandControlDescriptor,
      readCompleteText,
      scoreCandidateRect
    }
  };
})();
