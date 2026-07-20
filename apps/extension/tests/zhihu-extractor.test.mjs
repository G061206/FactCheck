import assert from "node:assert/strict";

await import("../src/content/zhihu-extractor.js");

const { testing } = globalThis.FactCheckZhihuExtractor;

const current = { id: "current" };
const longestButOffscreen = { id: "offscreen" };
assert.equal(
  testing.chooseCurrentCandidate([
    {
      node: longestButOffscreen,
      rect: { top: 1200, bottom: 3600 }
    },
    {
      node: current,
      rect: { top: 80, bottom: 680 }
    }
  ], 800),
  current,
  "should select the answer occupying the current viewport instead of an offscreen long answer"
);

const answerCoveringAnchor = { id: "covering-anchor" };
const answerNearBottom = { id: "near-bottom" };
assert.equal(
  testing.chooseCurrentCandidate([
    {
      node: answerNearBottom,
      rect: { top: 580, bottom: 900 }
    },
    {
      node: answerCoveringAnchor,
      rect: { top: -200, bottom: 560 }
    }
  ], 800),
  answerCoveringAnchor,
  "should prefer the answer containing the reading anchor"
);

assert.equal(
  testing.isExpandControlDescriptor({
    text: "阅读全文",
    className: "Button ContentItem-more"
  }),
  true
);
assert.equal(
  testing.isExpandControlDescriptor({
    text: "",
    className: "Button ContentItem-expandButton"
  }),
  true
);
assert.equal(
  testing.isExpandControlDescriptor({
    text: "展开其他 4 条回复",
    className: "Button"
  }),
  false
);
assert.equal(
  testing.isExpandControlDescriptor({
    text: "收起",
    className: "Button ContentItem-more"
  }),
  false
);

assert.equal(
  testing.readCompleteText({
    innerText: "当前可见的摘要",
    textContent: "当前可见的摘要，以及折叠区域中的完整正文"
  }),
  "当前可见的摘要，以及折叠区域中的完整正文",
  "should keep the longer raw RichText content when rendered text is clipped"
);

const originalGlobals = {
  document: globalThis.document,
  getComputedStyle: globalThis.getComputedStyle,
  location: globalThis.location,
  Node: globalThis.Node,
  window: globalThis.window
};
let expanded = false;
let expandClicks = 0;
const answerItem = {
  nodeType: 1,
  isConnected: true,
  className: "ContentItem AnswerItem",
  get innerText() {
    return expanded
      ? "这是展开后的完整回答正文，包含足够多的文字用于验证提取流程能够返回全部内容。".repeat(4)
      : "这是折叠状态下的回答摘要，长度足够成为候选回答。";
  },
  get textContent() {
    return this.innerText;
  },
  matches(selector) {
    if (selector === "[data-zop]") return true;
    if (selector === ".ArticleItem, .PinItem") return false;
    return selector === ".AnswerItem";
  },
  closest(selector) {
    if (selector.includes("Comment")) return null;
    return selector === ".AnswerItem" ? this : null;
  },
  getAttribute(name) {
    if (name === "data-zop") {
      return JSON.stringify({
        type: "answer",
        itemId: "answer-integration-test"
      });
    }
    return null;
  },
  querySelector(selector) {
    if (selector === "[data-zop]") return this;
    return null;
  },
  querySelectorAll(selector) {
    if (selector === ".RichText") return [richText];
    if (selector.includes(".ContentItem-more")) return expanded ? [] : [expandControl];
    return [];
  },
  getBoundingClientRect() {
    return {
      top: 80,
      bottom: 680,
      width: 720,
      height: 600
    };
  }
};
const richText = {
  nodeType: 1,
  className: "RichText ztext",
  parentElement: {
    closest() {
      return null;
    }
  },
  get innerText() {
    return answerItem.innerText;
  },
  get textContent() {
    return answerItem.textContent;
  },
  matches(selector) {
    return selector === ".ztext.RichText, .RichText.ztext";
  },
  closest(selector) {
    if (selector === ".AnswerItem") return answerItem;
    if (selector === ".RichContent-inner" || selector === ".RichContent") return answerItem;
    return null;
  }
};
const expandControl = {
  nodeType: 1,
  className: "Button ContentItem-more",
  disabled: false,
  innerText: "阅读全文",
  textContent: "阅读全文",
  getAttribute() {
    return null;
  },
  click() {
    expandClicks += 1;
    expanded = true;
  },
  getBoundingClientRect() {
    return {
      width: 80,
      height: 32
    };
  }
};

globalThis.Node = { ELEMENT_NODE: 1 };
globalThis.window = {
  innerHeight: 800,
  getSelection() {
    return null;
  }
};
globalThis.location = {
  pathname: "/question/1/answer/answer-integration-test"
};
globalThis.getComputedStyle = () => ({
  display: "block",
  visibility: "visible",
  opacity: "1"
});
globalThis.document = {
  querySelectorAll() {
    return [answerItem];
  },
  querySelector() {
    return null;
  }
};

try {
  const integrationResult = await globalThis.FactCheckZhihuExtractor.extractCurrentAnswer({
    node: answerItem,
    answerId: "answer-integration-test",
    index: 0
  });
  assert.equal(expandClicks, 1, "should click the answer body expansion control once");
  assert.ok(
    integrationResult.text.includes("展开后的完整回答正文"),
    "should return the expanded RichText body"
  );
  assert.ok(integrationResult.text.length > 100, "should return more than the collapsed summary");
} finally {
  for (const [key, value] of Object.entries(originalGlobals)) {
    if (value === undefined) {
      delete globalThis[key];
    } else {
      globalThis[key] = value;
    }
  }
}

console.log("Zhihu extractor tests passed.");
