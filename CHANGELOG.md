# Changelog

All notable changes to `dsh-council-room` will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [0.2.3] - 2026-12-22

### Fixed
- **群聊随时插话不丢失、不打断输入**：修复成员发言生成期间发送人类消息会被旧内存状态覆盖或撞 ID 的并发竞态，确保消息立即上墙并在下一位成员发言时第一时间被看到；连续发消息改为串行排队不再报 409；SSE 刷新时保留输入框焦点、光标与中文输入法组合态，支持直接 `Enter` 发送（`Shift+Enter` 换行）。

## [0.2.2] - 2026-12-22

### Fixed
- 修复 DSH Cordis 4 宿主插件激活挂起问题：将 `src/plugin-host.mjs` 的 `inject` 改为标准数组 `['webServer']`（避免 Cordis 把 `required`/`optional` 键名误解析为服务名），同步修正 `ctx.webServer.register({ kind: 'prefix', path, handler })` 路由注册格式并改为同步 `apply`。

## [0.2.1] - 2026-12-22

### Added
- 新增插件图标 `assets/icon.svg`（在 `package.json` 中声明 `icon` 字段）与 `docs/assets/` 四张脱敏界面预览图，并在 `README.md` 顶部及功能章节展示，适配 DSH 插件市场卡片与详情页预览。

### Changed
- 统一 GitHub 仓库与 npm 包名为 `dsh-council-room`。

## [0.2.0] - 2026-12-22

### Added
- **DSH Web 侧边栏插件化**：新增 `cordis.patch.yml`、`src/plugin-host.mjs`、`src/plugin-client.js`，在侧边栏注册「思想圆桌」入口并挂载 `/roundtable/`，数据默认落盘 `~/.dsh/roundtable/`，插件升级不丢失历史记录。
- **实时群聊模式**：支持成员匿名串行发言（互不知晓底层模型与 AI 身份）、自主引用回复、拟真「正在输入中」动画气泡，人类群主可随时插话定性牵引。
- **双盲提炼 + 独立裁决 + 第二轮三态策略**：支持 A/B 双盲议题提炼对照、独立裁决模型整理最终总结、观点挑选后自由切换「跨视角重构 / 并列对照 / 单轮结束」。
- **同模型分饰多角 & 持久化角色库**：支持「多模型隔离」与「同模型分饰多角」对比，内置并支持自定义新增/管理角色库。
- **一屏统一画廊首页 + 历史归档页**：新议题卡融入艺术海报画廊，封面直接展示「✦ 最终拍板」结论；新增历史归档页（近半年思考热点图 + 月历视角按日筛选）。
- **Token 与积分统计 + 全局暂停/终止 + 明暗主题切换**：支持全局与单场 Token 消耗分析、WorkBuddy 积分只读展示、随时暂停/终止运行中的讨论、深色/浅色主题一键切换。

### Changed
- 零第三方 npm 运行时依赖（仅需 Node 22+），移除全部硬编码本机路径并新增 `check:pii` 发布前隐私自检脚本。

## [0.1.0] - 2026-12-21

### Added
- 初版独立本地 Web 应用：隔离盲写、观点汇总剪枝、非原作者交叉变异、决策审阅包与 Markdown 导出。
