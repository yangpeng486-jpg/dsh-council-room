# 思想圆桌 · dsh-council-room

<p align="center">
  <img src="https://raw.githubusercontent.com/yangpeng486-jpg/dsh-council-room/main/docs/assets/hero-gallery.png" alt="思想圆桌 · 一屏艺术画廊首页" width="100%" />
</p>

面向 **DeepSeek Harness（DSH）** 的多 Agent 碰撞与匿名实时群聊插件。

把拿不准的产品决策、技术取舍或开放议题交给多个大模型（或同一个模型分饰多个角色），用结构化流程暴露分歧、避免一言堂，最后把最终拍板权交回给你。

- **零第三方运行时依赖**：仅需 Node.js `>= 22.0.0`，无构建步骤，安装即用。
- **两种使用形态**：既可作为 **DSH Web 侧边栏插件** 内嵌使用，也可独立运行 `npx dsh-council-room`。
- **数据与升级安全**：插件模式下数据默认持久化在 `~/.dsh/roundtable/`，独立于 `node_modules`，升级插件零数据丢失。

---

## 核心功能

### 1. 深度碰撞（适合做决策 / 找盲区）

<p align="center">
  <img src="https://raw.githubusercontent.com/yangpeng486-jpg/dsh-council-room/main/docs/assets/deep-collision.png" alt="深度碰撞：双盲提炼、独立作答与裁决拍板" width="100%" />
</p>
- **双盲议题提炼**：由两位主持人背靠背整理中立议题并公开差异，避免单个主持人带偏方向。
- **第 1 轮 · 独立作答**：所有参与模型/角色在完全隔离的上下文中并发作答，互不可见。
- **观点挑选**：自动汇总「高频共识」与「独特视角」，逐条保留、淘汰或加批注。
- **第 2 轮 · 三态推进**：支持 **跨视角重构**（强制程序校验：绝不把观点交回原作者）、**并列对照展示**（不做改写，保留原文条件）或 **单轮直接结束**。
- **独立裁决与拍板**：由单独指定的裁决模型梳理不可兼得的权衡与最小验证动作，由你最终拍板，拍板结论自动展示在首页封面。

### 2. 实时群聊（适合自由发散 / 辩论）

<p align="center">
  <img src="https://raw.githubusercontent.com/yangpeng486-jpg/dsh-council-room/main/docs/assets/group-chat.png" alt="匿名实时群聊：成员隐藏底层模型身份自由交锋" width="100%" />
</p>
- **成员彼此匿名**：群聊上下文严格隐藏底层模型名称与 AI 身份，避免“按模型名站队或互相客套”。
- **串行自由交锋**：成员自主挑选最想反驳、补充或追问的发言进行引用回复，等待时显示拟真的「正在输入中」状态。
- **人类随时插话定调**：你作为群主可随时在底部发送引导、暂停、再聊一轮，或一键结束并生成会议纪要。

### 3. 效率与工作台体验

<p align="center">
  <img src="https://raw.githubusercontent.com/yangpeng486-jpg/dsh-council-room/main/docs/assets/archive-heatmap.png" alt="历史归档与近半年思考热点图（浅色主题）" width="100%" />
</p>
- **多模型隔离 vs 同模型分饰多角**：一键切换对比，内置并支持自定义持久化「角色库」。
- **动态同步 DSH 模型池**：自动导入你在 DSH 中已接入的模型，随时刷新。
- **一屏艺术画廊 + 历史归档**：首页将新议题与历史海报融为统一画廊；支持归档议题并在「历史归档」页通过 **近半年思考热点图** 与 **月历视角** 按日期检索。
- **消耗与积分统计**：单场与全局 Token 统计（按模型/按阶段分布），支持只读展示 WorkBuddy 本地积分余额。
- **全局暂停 / 终止 & 明暗主题切换**：运行中随时中止且保留已完成内容；支持深色 / 浅色一键切换。

---

## 安装与使用

### 方式一：作为 DSH Web 侧边栏插件安装（推荐）

在 DSH 插件市场搜索 `dsh-council-room`，或在终端执行：

```bash
dsh plugin --profile web add dsh-council-room
```

重启 DSH Web 后，左侧边栏即会出现 **「思想圆桌」** 入口。

> 也可直接从 GitHub 安装：
> ```bash
> dsh plugin --profile web add github:yangpeng486-jpg/dsh-council-room
> ```

### 方式二：作为独立本地 Web 应用运行

```bash
npx dsh-council-room --port 3090
# 打开 http://127.0.0.1:3090
```

---

## 环境变量与数据目录

| 变量 | 默认值 | 说明 |
|---|---|---|
| `DSH_HOME` | `~/.dsh` | DSH 配置目录 |
| `ROUNDTABLE_DATA_DIR` | 插件模式 `~/.dsh/roundtable`<br>独立模式 `./data` | 讨论记录、自定义预设、角色库与导出目录 |
| `DSH_ROUNDTABLE_PROFILE` | 自动探测（`council` → `headless` → `web`） | 调用模型使用的 DSH profile |
| `DSH_BIN` | 自动探测 | 指定 `dsh` 可执行文件路径 |
| `PORT` / `HOST` | `3090` / `127.0.0.1` | 独立运行时的监听端口与地址 |

---

## 版本管理与升级

- 遵循 [Semantic Versioning](https://semver.org/)：
  - `0.2.x`（Patch）：Bug 修复与交互细节优化；
  - `0.x.0`（Minor）：新增模式、能力或非破坏性数据结构扩展；
  - `1.0.0`（Major）：稳定 API 与插件协议基线。
- 升级插件（`dsh plugin --profile web update dsh-council-room`）只会替换 `node_modules` 中的代码，不会触碰 `~/.dsh/roundtable/` 下的历史讨论、自定义模式与角色库。

## 开发与验证

```bash
npm test          # 运行单元测试（mock runner，不产生模型费用）
npm run check:pii # 发布前隐私与硬编码路径自检
npm pack --dry-run # 预览最终发布的 npm 包文件清单
```

## License

[MIT](./LICENSE)
