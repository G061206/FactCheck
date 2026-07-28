# AI 事实核验浏览器插件开发文档

版本：v0.1  
日期：2026-05-22  
项目代号：FactCheck Floating Ball

## 项目概述

本项目是一个 Manifest V3 浏览器插件。用户在知乎、微信公众号等文字页面点击悬浮球后，插件提取选中文本或页面正文，使用 AI 拆解待核实事实，并结合网页搜索和本地计算生成结构化事实核验报告。

## 当前架构

插件运行在 BYOK 纯插件模式，不需要启动本地 API 服务。模型和可选搜索请求直接从扩展后台发送到用户授权的服务商域名。

```mermaid
flowchart LR
  User["用户"] --> Page["文字页面"]
  Page --> CS["Content Script: 悬浮球、文本提取、结果抽屉"]
  CS --> SW["Service Worker: 缓存、核验流程"]
  SW --> LLM["OpenAI-compatible API"]
  SW --> Search["Brave Search API"]
  SW --> Calc["本地计算"]
  LLM --> SW
  Search --> SW
  Calc --> SW
  SW --> CS
```

## 核验流程

```mermaid
flowchart TD
  A["输入文本"] --> B["LLM 抽取待核实事实清单"]
  B --> C["为每条事实生成搜索词和核实方式"]
  C --> D["Brave Search 检索网页证据"]
  C --> E["本地计算涨幅、比例等数值关系"]
  D --> F["证据合并与去重"]
  E --> F
  F --> G["LLM 基于证据生成核验报告"]
  G --> H["抽屉展示结论、事实、证据、限制说明"]
```

未配置模型 API Key 时，插件会提示先完成 LLM Provider 配置。未配置 Brave Search Key 时，插件不会联网搜索，但仍会执行本地计算。

## 主要模块

- `apps/extension/manifest.json`：声明权限、内容脚本、后台脚本、设置页。
- `apps/extension/src/content/content.js`：悬浮球、文本提取、抽屉 UI。
- `apps/extension/src/background/service-worker.js`：消息路由、缓存、设置读取。
- `apps/extension/src/background/byok-storage.js`：非敏感设置、会话/本地密钥和旧配置迁移。
- `apps/extension/src/background/factcheck-core.js`：事实抽取、搜索、计算、模型判定核心逻辑。
- `apps/extension/src/options/`：模型、Brave Search、站点开关和隐私设置。
- `apps/api/`：保留为本地开发和测试参考，不再是插件运行必需项。

## 权限

默认权限：

- `storage`：保存设置和可选本地缓存。
- `activeTab`：用户点击扩展按钮后临时注入内容脚本。
- `scripting`：动态注入内容脚本。
- `alarms`：定时清理超过约 6 小时的本地报告缓存。

默认 host permissions：

- `https://*.zhihu.com/*`
- `https://mp.weixin.qq.com/*`

模型、Brave Search 和其他启用站点均为可选 host permission。设置页只在保存或测试连接时请求当前配置实际需要的 origin；关闭站点或更换 Provider 后会撤销不再需要的授权。

## 设置项

- LLM Provider：
  - `providerPreset`：预设 provider，当前支持百炼 DashScope、OpenAI、DeepSeek 和自定义。
  - `openaiApiKey`：OpenAI-compatible API Key。
- API Key：模型服务密钥。
- Base URL：例如 `https://dashscope.aliyuncs.com/compatible-mode/v1`。
- 模型：例如 `qwen3.6-plus`。
- Brave Search API Key：可选网页证据检索密钥。
- 启用站点：知乎、微信公众号、微博、X、Medium、通用网页。
- 本地历史：可选缓存 6 小时内的相同文本核验结果。

## 隐私原则

- 只在用户确认后发送待核验文本。
- 不读取输入框、私信、Cookie、账号资料或浏览历史。
- API Key 与普通设置分键保存且不在设置页回显；默认使用会话存储，长期本机保存需要用户主动选择。
- 自定义 Provider 与可选站点按精确 origin 请求权限。
- 页面 URL 在发送前移除查询参数和片段。
- 所有模型输出在 UI 渲染前做 HTML 转义。
- 来源链接在新标签页打开。

## 测试

```powershell
npm test
```

当前测试覆盖：

- 事实抽取和报告结构。
- OpenAI-compatible provider 包装结构兼容。
- Brave Search provider 响应结构归一化。
- 本地计算证据。
- Manifest V3 文件结构校验。
