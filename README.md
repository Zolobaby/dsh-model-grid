# DSH Model Grid · 模型网格

A compact model picker for DeepSeek Harness: scan providers, filter by role, and switch models without a long dropdown.

把 DSH 输入框旁的模型选择器换成紧凑网格。支持搜索、用途标签、视觉通道底色、手动隐藏，以及可选的套餐额度联动。

![Light preview](assets/light.png)

## Features / 功能

- 按提供商分组；内容放得下时三列，较长时两列，窄窗口单列。
- 搜索模型、提供商或用途；代码、推理、视觉、长文、日常可多选筛选。
- 「标签」编辑用途，「恢复」清除本机自定义标签；重要用途在前，空间不足时隐藏末尾完整标签。
- ModLens 视觉入口归入对应提供商，以整卡淡蓝灰底色区分；仍选择原始 provider/model 路由。
- 浅色与深色主题、键盘焦点、减少动态效果与减少透明度支持。
- 可选套餐额度联动：剩余额度多的靠前，耗尽的收起；当前模型不自动切走。
- 运行请求明确报告 API 无余额时，按实际 provider 在本浏览器跨会话收起该通道；已选模型保留但禁用，充值后可恢复。
- 切换明确报告 `compaction still above threshold` 时，仅在当前对话暂时收起目标模型；「恢复重试」可重新显示。不会禁用整个提供商。

## Install / 安装

在 DSH 的插件安装界面使用此 GitHub 仓库地址，或下载 [Releases](https://github.com/Zolobaby/dsh-model-grid/releases) 的 `.tgz` 安装包。包已包含可运行的 JavaScript，无需构建。

仓库：`https://github.com/Zolobaby/dsh-model-grid`

需要 DSH `>=0.2.1-rc.1 <0.3.0`，以及宿主提供的 `client-ui-slots`、`client-ui-model-selection`、`client-locale`。禁用本包即可恢复宿主模型选择器。请勿同时启用其他接管 `conversation.input.model` 的替代选择器。

## Optional quota integration / 可选额度联动

**公开版默认关闭。** 面板中点击「启用额度联动」才读取现有 `remote.costMeter.getState()`。不提供密钥，不发起额外的供应商 API 请求；没有该服务时保留模型列表。

内置识别的路由：`zai-coding-cn` / `zai-coding`、`minimax-cn` / `minimax`、`kimi-coding`、`arkcli-agent-plan`、`xiaomi` / `xiaomi-token-plan-*`。只有这些路由实际使用对应套餐时才启用；如果同名路由接的是独立付费 API，请保持关闭。自定义网关不自动继承套餐额度。

有效周期取最少剩余百分比；任何有效周期达到 100% 时收起该通道。过期、错误、已过重置时刻的数据不据旧值隐藏；当前选中的模型始终保留。面板打开期间每 30 秒读取费用服务已有快照；读数恢复后重新显示。无限额度和余额文本不当作耗尽比例。

## Capability labels / 能力标签的边界

用途标签是**可编辑的检索提示**，初始值来自名称关键词，并非模型能力认证。宿主目录没有完整透传图片模态、上下文长度时，可能漏标或误标；可通过「标签」修正。视觉底色用于已识别的视觉通道，不代表作图能力，也不保证底层模型原生看图。

套餐额度、API 连通性和当前对话上下文限制是不同的状态。本包不主动探测每个 API 是否可用。明确上下文超限只在当前会话收起目标模型；明确余额不足从实际请求头与终止错误归因到精确 provider，跨会话记录到本浏览器，标准入口与视觉包装入口不互相推断余额。普通网络、限流、认证或压缩服务错误不产生余额记录。

余额记录最长保留 24 小时，每分钟清理过期记录；旧历史不会重新触发。记录过期只是恢复待尝试，不表示已充值。点击「充值后恢复」，或观察到对应通道的成功响应，都会清除收起状态。恢复后旧错误不会反复把通道隐藏。切换时的余额错误可能来自压缩模型，因此不会仅按切换目标推断计费通道。

## Privacy / 数据

不包含账号配置、密钥、个人额度或聊天内容；无遥测。手动标签、隐藏通道、额度开关和短期余额失败状态保存在当前浏览器的 localStorage；余额记录只含 provider 标识、时间和状态，不保存原始错误或对话。额度服务结果只在内存中参与排序。

## Development / 开发与验证

```sh
npm ci
npm run check
npm test
npx playwright install chromium
npm run test:browser
```

也可用已安装的 Chrome：`PLAYWRIGHT_CHANNEL=chrome npm run test:browser`。

截图与浏览器测试使用模拟目录和模拟额度，**不是供应商能力或真实 API 可用性的证明**。测试覆盖额度边界、选路、标签编辑/恢复、三列/两列/窄屏和上下文失败后收起/恢复。截图输出至 `artifacts/`。

MIT License. This is a community project; it is not affiliated with Apple or DeepSeek.
