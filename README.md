# FactCheck Floating Ball

一个运行在 Chrome / Edge 上的 AI 事实核验浏览器扩展。用户在知乎、微信公众号等文字页面中点击悬浮球，扩展会提取选中文本或页面正文，经用户确认后调用 OpenAI-compatible 模型和可选的 Brave Search，生成结构化事实核验报告。

当前采用 BYOK（Bring Your Own Key）模式：扩展直接调用用户选择的模型与搜索服务，不依赖项目自建中转服务。

## 功能概览

- Manifest V3 浏览器扩展，支持 Chrome 和 Edge。
- 在知乎、微信公众号页面自动显示事实核验悬浮球。
- 支持工具栏点击后向其他网页临时注入内容脚本。
- 优先核验用户选中的文本；未选中文本时提取当前页面正文。
- 用户确认后才发送待核验文本。
- 支持 OpenAI-compatible API，包括阿里百炼 DashScope、OpenAI、DeepSeek 和自定义接口。
- 可选 Brave Search 网页证据检索。
- LLM 先抽取待核实事实清单，再结合搜索证据和本地计算生成结论。
- 内置本地计算证据，例如涨幅、百分比对比。
- 设置页支持模型配置、搜索 Key、站点开关和本地缓存开关。
- 密钥默认只保存在当前浏览器会话；用户也可明确选择长期保存在本机。
- 支持在保存前测试模型与 Brave Search 连接，并按 API 域名、可选站点精确申请权限。

## 使用方式

1. 打开 Chrome 或 Edge 的扩展管理页。
2. 开启开发者模式。
3. 选择“加载已解压的扩展程序”。
4. 选择本项目的 `apps/extension` 目录。
5. 打开扩展设置页，填写模型配置：
   - Provider 预设：百炼 DashScope、OpenAI、DeepSeek 或自定义
   - API Key
   - Base URL，例如 `https://dashscope.aliyuncs.com/compatible-mode/v1`
   - 模型，例如 `qwen3.6-plus`
   - Brave Search API Key，可选但建议填写
   - 密钥保存方式：推荐“仅当前浏览器会话”
   - 点击“测试连接”，确认模型和搜索服务可用
6. 打开知乎或微信公众号文章页，点击右下角悬浮球开始核验。

未配置 LLM API Key 时，扩展会提示先完成模型配置。未配置 Brave Search API Key 时，扩展不会进行网页搜索，但仍会执行事实抽取和本地计算。

## 隐私说明

- 扩展只会在用户点击“开始核验”后发送文本。
- API Key 与普通设置分开保存，设置页不会回显已保存的完整 Key。
- 默认使用浏览器会话存储，关闭浏览器后清除；只有用户明确选择时才长期保存在本机扩展存储中。
- 待核验文本会发送到用户配置的模型接口。
- 配置 Brave Search API Key 后，扩展会把查询词发送到 Brave Search。
- 扩展不会主动读取 Cookie、账号资料、私信、输入框内容或浏览历史。
- 本地历史缓存默认关闭；开启后，相同文本的核验报告会在本机缓存约 6 小时。
- 页面 URL 发送前会移除查询参数和片段，避免把 URL 中的临时令牌带给模型。

## 项目结构

```text
apps/
  api/                 本地开发和测试参考 API，不是扩展运行必需项
  extension/           可直接加载的浏览器扩展目录
packages/
  shared/              扩展端和 API 端共用的事实核验核心逻辑
scripts/
  sync-extension-shared.mjs
  validate-extension.mjs
docs/
  factcheck-extension-dev.md
  phase-one-progress.md
```

扩展发布和本地加载都以 `apps/extension` 为根目录。Chrome 扩展不能直接 import 根目录外的 `packages/shared`，所以共享源码需要同步到 `apps/extension/src/shared`。

## 开发

要求 Node.js 20 或以上。

```powershell
npm test
```

`npm test` 会依次执行：

```powershell
npm run api:test
npm run check:extension
```

其中 `check:extension` 会先运行：

```powershell
npm run extension:sync-shared
```

这个脚本会把 `packages/shared/src` 同步到 `apps/extension/src/shared`，保证扩展目录可以独立加载。

如果只改了 shared 代码，并且想马上在浏览器里重载扩展，可以手动运行：

```powershell
npm run extension:sync-shared
```

## 可选本地 API

项目保留了一个本地 API 作为开发和测试参考：

```powershell
npm run api:dev
```

启动后默认监听：

```text
http://localhost:8787
```

出于安全考虑，本地 API 默认只监听 `127.0.0.1`，浏览器跨域请求默认拒绝。若确需对外监听，必须同时配置：

```text
HOST=0.0.0.0
FACTCHECK_API_TOKEN=<足够长的随机令牌>
FACTCHECK_ALLOWED_ORIGINS=https://允许调用的前端域名
```

API 请求中的模型 Base URL 仅允许内置供应商地址。额外地址必须由服务端管理员通过逗号分隔的 `FACTCHECK_PROVIDER_BASE_URLS` 显式加入白名单。

当前扩展采用 BYOK 纯插件模式，正常使用不需要启动这个 API。

## 核验流程

```mermaid
flowchart TD
  A["用户选择文本或页面正文"] --> B["用户确认开始核验"]
  B --> C["LLM 抽取待核实事实清单"]
  C --> D["为每条事实生成搜索词和计算任务"]
  D --> E["Brave Search 检索网页证据"]
  D --> F["本地计算涨幅、比例等数值关系"]
  E --> G["合并证据"]
  F --> G
  G --> H["LLM 基于证据生成结构化报告"]
  H --> I["扩展抽屉展示结论、事实、证据和限制说明"]
```

## 打包发布

发布前建议先运行：

```powershell
npm test
```

然后把 `apps/extension` 目录内容打包为 ZIP。注意 ZIP 根目录必须直接包含 `manifest.json`：

```powershell
Compress-Archive -Path apps\extension\* -DestinationPath factcheck-extension-v0.2.0.zip -Force
```

发布到 Chrome Web Store 或 Microsoft Edge Add-ons 前，还需要补齐商店素材，例如扩展图标、截图、隐私政策链接和权限说明。

## 当前限制

- 仍是零依赖原生 JS 实现，尚未引入 React / Vite。
- 搜索证据依赖 Brave Search API Key。
- 尚未加入真实浏览器扩展 E2E 自动化测试。
- 发布商店前还需要补充 `icons` 和商店截图素材。
