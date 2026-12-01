# cursor-mcp-chat

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](https://nodejs.org/)

**给 Cursor 用的 MCP 反馈聊天页。** AI 干完活不直接结束对话，而是把汇报推到一个网页聊天页；你在页面里回复，AI 收到后接着干。一次请求里可以来回很多轮，AI 干活的时候你也能随时插话。

- **只做 Cursor，但做得深**：用 Cursor 的钩子读出真实的对话标题、把你的插话送进 AI 正在执行的任务、在 AI 提前收尾时把它叫回来。
- **一条命令接入**：`cursor-mcp-chat setup` 写好 MCP 和钩子配置，先备份、可重复运行、可一键撤销。
- **本机、零账号**：只监听 `127.0.0.1`，不需要 API Key，数据都在你自己的电脑上。

![聊天页：左侧是按 Cursor 对话分组的列表，中间是 AI 的汇报，底部是回复框](docs/images/chat-light.png)

<sub>聊天页：左侧是对话列表（转圈 = AI 执行中，倒计时 = 等你回复，灰色 = 已结束），中间是 AI 的汇报（Markdown、代码高亮、一键复制），底部是回复框，右上角是「结束对话」的倒计时。本文所有截图里的对话、额度和用量都是演示用的虚构数据。</sub>

> 想直接开始？跳到 [一键安装配置](#一键安装配置)。

---

## 与其他 MCP-feedback 项目的区别

「让 AI 收尾前停下来问你一声」这类开源项目已经有不少（对比见下面的表）。它们大多是**通用型**的：任何支持 MCP 的客户端都能接，AI 每调用一次反馈工具，就弹出一个窗口或页面让你填一次。

本项目反过来：**只服务 Cursor，把 Cursor 能提供的都用上。**

- **常驻的聊天页，不是每次弹窗。** 所有汇报进同一个网页聊天页，按 Cursor 里的真实对话分组，侧栏标出「执行中 / 等你回复 / 已结束」；历史保存在本机，页面连不上服务时也能翻看。汇报支持 Markdown 和代码高亮，回复可以带文字、图片、文件 / 文件夹路径。
- **AI 干活的时候也能插话。** 据各项目的 README，同类项目里你只能在 AI 调用反馈工具的那一刻回复。这里随时可以发：消息先放进输入框上方的「排队区」（可编辑、可删），默认等 AI 下次汇报时合并成一条回复；想让 AI 马上看到，点卡片上的 ↑ 立即发出——Cursor 下一次调用任何工具时，钩子会把它送进 AI 的上下文（图片也行），被取走之前还能撤回。
- **不只是 MCP 服务，还接了 Cursor 的钩子。** 三个钩子分别负责：读出对话在 Cursor 里的真实标题并区分同时开着的多个对话；送达排队消息；AI 提前收尾而网页对话还在等你时，把 AI 叫回来继续等。不装钩子也能用，只是少这几样。
- **长时间等你也不掉线。** 汇报（`collect_feedback`，立即返回）和等待（`wait_feedback`）分开：`wait_feedback` 一次最多挂 20 分钟并自动发心跳，躲开 Cursor 的 120 秒空闲超时；你 1 小时没回复才熔断、通知 AI 结束。
- **一键接入，一键撤销。** `cursor-mcp-chat setup` 写好 `mcp.json` 和 `hooks.json`：改之前备份、只动自己的条目、重复运行不产生重复条目，`--dry-run` 先看、`--remove` 撤销。同类项目一般要手写 `mcp.json`（interactive-mcp 提供了 Cursor 一键安装链接），据 README 也都没有钩子要配。
- **默认只许本机访问，不需要 API Key。** 只监听 `127.0.0.1`；校验 Host 和 Origin，挡住 DNS 重绑定，以及别的网站在浏览器里偷偷调接口。上游里需要 API Key 的 AI 对话 / 图片转文字已移除。代码里唯一的对外请求，是你自己添加 Token 后去 `cursor.com` 查询 Cursor 用量。
- **全机一个页面、一个固定端口。** 不管开几个 Cursor 窗口，聊天页都只有 `http://localhost:18053`（避开 macOS 上被「AirPlay 接收器」占用的 5000）；端口被别的程序占了就报错并告诉你是谁，**不换端口、不去结束别人的进程**（上游遇到端口冲突，会先尝试清理占用端口的进程，清理不掉就换一个端口）。

![AI 执行期间发指令：聊天流里是已发出、等 AI 取走的消息，输入框上方是排队区](docs/images/chat-queued.png)

<sub>AI 执行期间（左侧转圈、底部显示「执行中」）也能发指令。聊天流里的气泡是已经发出、等 AI 下一次调用工具时取走的消息，取走之前可以「撤回」；输入框上方的卡片是「排队区」，还没发出，AI 下次汇报时会合并成一条回复，点 ↑ 可以立即发出。</sub>

### 对比一览

**形态与接入**

| | cursor-mcp-chat（本项目） | [interactive-feedback-mcp](https://github.com/noopstudios/interactive-feedback-mcp) | [mcp-feedback-enhanced](https://github.com/Minidoracat/mcp-feedback-enhanced) | [mcp-feedback-collector-web](https://github.com/sanshao85/mcp-feedback-collector-web)（上游） | [interactive-mcp](https://github.com/ttommyth/interactive-mcp) |
| --- | --- | --- | --- | --- | --- |
| 交互形态 | 常驻网页聊天页，按 Cursor 对话分组 | Qt 桌面窗口 | Web UI（另有 Tauri 桌面壳，已进入仅维护状态） | 浏览器页面 | 终端提示 + 系统通知 |
| 面向的客户端 | 只做 Cursor | Cursor（也兼容 Cline、Windsurf） | Cursor、Cline、Windsurf、Augment、Trae | Claude Desktop、Cursor | Claude Desktop、Cursor、VS Code |
| 运行环境 | Node.js ≥ 18 | Python 3.11+、uv | Python、uv / uvx | Node.js ≥ 18 | Node.js（`npx`） |
| 接入方式 | `setup` 一键写好 `mcp.json` 和钩子 | 手写 `mcp.json`（先 `uv sync`） | 手写 `mcp.json`（`uvx`） | 手写 `mcp.json`（`npx` 或源码路径） | 手写 `mcp.json`，或点 Cursor 一键安装链接 |

**能力**

| | 本项目 | interactive-feedback-mcp | mcp-feedback-enhanced | mcp-feedback-collector-web | interactive-mcp |
| --- | --- | --- | --- | --- | --- |
| 使用 Cursor 钩子 | ✅ | — | — | — | — |
| 显示 Cursor 里的真实对话标题 | ✅ | — | — | — | — |
| AI 干活期间也能发消息（排队 / 实时送达） | ✅ | — | — | — | — |
| 对话历史持久保存 | ✅ | — | ✅ | — | — |
| 汇报支持 Markdown 渲染 | ✅ | — | ✅ | — | — |
| 回复可带图片 | ✅ | — | ✅ | ✅ | — |
| 回复可引用文件 / 文件夹路径 | ✅ | — | — | — | — |
| 内置 Cursor 额度 / 用量面板 | ✅ | — | — | — | — |
| 默认只许本机访问（Host / Origin 校验） | ✅ | 不适用 | ✅（v2.9.0 起） | — | 不适用 |
| 多语言界面 | —（仅简体中文） | — | ✅（繁中 / 简中 / 英） | — | — |
| SSH 远程 / WSL 的专门支持 | — | — | ✅ | — | — |

✅ = 该项目 README 明确写到；— = README 里没有提到（不代表一定没有）；不适用 = 这种形态没有网页服务。内容整理自各项目 README（2026-11-30），有出入欢迎提 issue。最后两行是本项目没有的，也如实列出。

### 怎么选

- 在本机用 Cursor，想要常驻的聊天页、随时插话、对话标题和钩子联动 → **本项目**。
- 用 Cline / Windsurf / Augment / Trae，或者需要 SSH 远程 / WSL、多语言界面 → **mcp-feedback-enhanced**。
- 想要原生桌面窗口，顺便在窗口里运行命令看输出 → **interactive-feedback-mcp**。
- 只想在终端里回答问题、收系统通知 → **interactive-mcp**。
- 想要一个网页反馈页，并且需要它自带的 AI 对话 / 图片转文字（要自备 API Key）→ **mcp-feedback-collector-web**（本项目的上游）。

本项目不把「省 Cursor 请求次数」当卖点（计费规则随套餐和时间变化）；它解决的是「一次任务里多轮沟通」的体验。

---

## 一键安装配置

需要：Cursor（设置里有 Hooks 页）、Node.js ≥ 18、macOS 或 Windows。

**① 安装（只做一次）**

```bash
git clone https://github.com/snoopy1024/cursor-mcp-chat.git
cd cursor-mcp-chat
npm install --omit=dev    # 构建产物 dist/ 已随仓库提供，不需要 build
npm link                  # 可选：让 cursor-mcp-chat 成为命令；不 link 就把下文的 cursor-mcp-chat 换成 node dist/cli.js
```

**② 一键接入 Cursor**

```bash
cursor-mcp-chat setup
```

**③ 重启 Cursor，然后验证**

- Settings → MCP 里 `cursor-mcp-chat` 变绿，列出 4 个工具；Settings → Hooks 里能看到 3 个钩子。
- 不依赖 AI 的验证：运行 `cursor-mcp-chat test-feedback`，会创建一条测试汇报并打开聊天页（默认地址 `http://localhost:18053`），在页面里回复即可。

**④ 让 AI 用起来**：在项目目录运行 `cursor-mcp-chat setup --rule`，或者把规则贴进 Cursor Settings → Rules，见下面的 [让 AI 用起来](#让-ai-用起来)。

### setup 会改什么

| 位置 | 写入内容 |
| --- | --- |
| `~/.cursor/mcp.json` | 增加一个 `cursor-mcp-chat` 服务：`node` 的绝对路径 + `dist/cli.js`，`timeout` 为 3600000，`MCP_TRANSPORT_MODE=stdio`；args 里带 `--max-semi-space-size=1`，实测每个 MCP 进程少占约 7~12MB 内存 |
| `~/.cursor/hooks.json` | 增加 3 个钩子：`beforeMCPExecution`（`claim-hook`）、`postToolUse`（`queued-hook`）、`stop`（`stop-hook`，带 `--tool-prefix`） |
| 当前目录的 `.cursor/rules/` | 仅加了 `--rule` 时：生成 `cursor-mcp-chat.mdc`（已存在不会覆盖） |

Windows 上配置目录是 `%USERPROFILE%\.cursor`，命令在 PowerShell 里一样用。

**可以放心运行：**

- 改之前先把原文件备份成 `.bak-时间`；
- 只动本应用的条目，你已有的其他 MCP 和钩子原样保留；
- 重复运行不会产生重复条目；原文件的权限也会保留（`mcp.json` 常见的 0600 不会被放宽）；
- 先校验再写入：缺文件、找不到 Python、平台不支持时直接报错，不会写一半；
- `--dry-run` 只显示结果；`--remove` 一键撤销（同样先备份）。

| `setup` 选项 | 说明 |
| --- | --- |
| `--rule` | 同时在当前目录生成规则文件（让 AI 每次都走聊天页） |
| `--port <n>` | 聊天页端口（默认 18053） |
| `--sound` | 额外装「AI 要汇报时响一声」钩子（仅 macOS，见下面「可选钩子」） |
| `--max-guard` | 额外装「开着 MAX / 高成本模式时拦截」钩子（需要 Python 3，见下面「可选钩子」） |
| `--dry-run` | 只显示结果，不写任何文件 |
| `--remove` | 撤销 `setup` 写入的配置（核心钩子和可选钩子都会撤掉） |
| `--cursor-dir <path>` | Cursor 配置目录（默认 `~/.cursor`） |

### 升级、迁移、卸载

- **升级**：`git pull && npm install --omit=dev`，然后重启 Cursor。路径没变，不用重新 `setup`。
- **换了 Node 版本（nvm 等），或移动 / 重命名了仓库目录**：重新运行一次 `cursor-mcp-chat setup`。配置里写的是绝对路径，所以请把仓库放在一个固定的位置。
- **卸载**：`cursor-mcp-chat setup --remove`，再删掉仓库目录。

### 可选钩子

脚本都在仓库的 `hooks/` 下（每个钩子一个文件夹，不参与编译）。`setup` 把它们的**绝对路径**写进 `hooks.json`，由 Cursor 直接调用。默认不装，需要时加选项：

| 选项 | 目录 | 事件 | 作用 |
| --- | --- | --- | --- |
| `--sound` | `hooks/feedback-sound/` | `beforeMCPExecution`（匹配 `collect_feedback`） | AI 要汇报时响一声；换铃声就覆盖同目录的 `feedback-ding.mp3` |
| `--max-guard` | `hooks/max-guard/` | `beforeSubmitPrompt`、`beforeMCPExecution` | 对话开着 MAX 模式、或模型在你的套餐里只能以 MAX 运行时拦截，避免按 token 计费；读不到状态或出任何错都放行；日志在数据目录的 `max-guard.log`（只记模型和决定，不记提示词和工具入参） |

重复运行 `setup`（比如换了 Node 版本）不会删掉已装的可选钩子；要刷新它们写进去的路径，带上同样的选项再运行一次。`--remove` 会连它们一起撤掉。

<details>
<summary>不用 setup，手动配置</summary>

`mcp.json`：

```json
{
  "mcpServers": {
    "cursor-mcp-chat": {
      "command": "node 的绝对路径",
      "args": ["<仓库路径>/dist/cli.js"],
      "timeout": 3600000,
      "env": { "MCP_TRANSPORT_MODE": "stdio" }
    }
  }
}
```

`hooks.json`（`stop` 钩子里的 `--tool-prefix` 要和上面 `mcpServers` 里的名字一致）：

```json
{
  "version": 1,
  "hooks": {
    "beforeMCPExecution": [{ "command": "node 的绝对路径 <仓库路径>/dist/hooks/claim-hook.js", "matcher": "collect_feedback", "timeout": 10 }],
    "postToolUse": [{ "command": "node 的绝对路径 <仓库路径>/dist/hooks/queued-hook.js", "timeout": 10 }],
    "stop": [{ "command": "node 的绝对路径 <仓库路径>/dist/hooks/stop-hook.js --tool-prefix cursor-mcp-chat", "timeout": 10, "loop_limit": 6 }]
  }
}
```

⚠️ `args` 里**不要加 `--debug`**：Cursor 要求 stdout 是纯净的 JSON，任何多余输出都会让 MCP 解析失败。调试请在命令行里单独运行 `cursor-mcp-chat --debug`。`node` 要写绝对路径：从 Dock / 开始菜单启动的 Cursor 往往没有完整的 PATH。

</details>

---

## 让 AI 用起来

`setup` 只负责把服务接进 Cursor。要让 AI 真的走聊天页，还需要一条规则告诉它「提问和汇报都用 `collect_feedback`，一直等到你回复为空才结束」。二选一：

- **只对当前项目生效**：在项目目录运行 `cursor-mcp-chat setup --rule`，生成 `.cursor/rules/cursor-mcp-chat.mdc`。
- **对所有项目生效**：把下面的正文（去掉最上面 `---` 之间的头部）贴进 Cursor Settings → Rules。

`setup --rule` 生成的规则原文：

```markdown
---
description: 所有提问、汇报都通过 cursor-mcp-chat 聊天页，并一直等到用户回复为空再结束；不留后台任务
alwaysApply: true
---

# 反馈聊天页（cursor-mcp-chat）

- 想向用户提问、确认、汇报进度或结果时，一律调用 MCP 工具 `cursor-mcp-chat.collect_feedback`，不要只在聊天窗口里说完就结束。
  - `title`：项目或任务的简短名称；同一个 Cursor 对话每次必须传完全相同的标题。
  - `work_summary`：汇报内容，支持 Markdown。
- `collect_feedback` 返回 `session_id` 后，立刻调用 `cursor-mcp-chat.wait_feedback({ session_id })`，不要传 `wait_seconds`。
  - 返回 `waiting` 是正常的：马上再调用一次，直到用户回复，不要写最终回答。
  - 返回 `timed_out`：用 `collect_feedback` 开一个新会话继续（`work_summary` 填 "."，`title` 不变）。
- 每轮开始先调用 `cursor-mcp-chat.check_pending_instructions`（`title` 和 `collect_feedback` 保持一致）；返回非空就先处理这些指令。
- 准备结束本次请求前，必须再汇报一次并等待回复：用户有内容就继续处理并再汇报；只有用户反馈为空，或明确说结束，才可以结束。

# 不要留下后台任务

- 不要用后台模式启动命令（Shell 的 `block_until_ms: 0`），也不要让前台命令超时被自动转入后台（耗时长的命令把 `block_until_ms` 设够）。
- 原因：Cursor 会在一轮结束时，为「已结束但没被确认」的后台任务自动发起新一轮对话，白白计一次请求。
- 验证用的临时服务 / 浏览器，写成一个前台脚本（起服务 → 做事 → 关服务）一次跑完；确实用了后台任务，结束前对每个任务调用 `AwaitShell`（`shell_id` + `block_until_ms: 0`）确认一次。
```

---

## 它由三部分组成

```text
 Cursor 窗口 A ─┐
 Cursor 窗口 B ─┼─ stdio ─▶ MCP 进程（每窗口一个，只转发）─ HTTP ─▶ 后台服务（全机唯一）◀── 浏览器：聊天页
 Cursor 窗口 C ─┘                                                       ▲
                                                                        │ 读写
 Cursor 钩子（claim / queued / stop）◀───────── 数据目录（对话记录、排队消息）┘
```

**MCP 服务**：给 AI 4 个工具。

| 工具 | 作用 |
| --- | --- |
| `collect_feedback` | 汇报并开会话，立即返回 `session_id`；`title` 把汇报归到同一个对话，`work_summary` 支持 Markdown |
| `wait_feedback` | 等你回复，一次最多挂 20 分钟并自动发心跳；返回 `waiting` 就再调一次 |
| `poll_feedback` | 立即查一下会话状态，不等待（断线重连后找回结果用） |
| `check_pending_instructions` | 取走你提前排好的指令（只取这个对话的，先进先出） |

**网页聊天页**：由一个常驻的后台服务提供，**端口固定（默认 18053），全机只有这一个**。各个 Cursor 窗口里的 MCP 进程自己不监听端口，只把工具调用转给它。

**Cursor 钩子**：

| 钩子 | 事件 | 作用 |
| --- | --- | --- |
| `claim-hook.js` | `beforeMCPExecution`（匹配 `collect_feedback`） | 读出 Cursor 对话标题，聊天页显示真实标题，并区分同时开着的多个对话 |
| `queued-hook.js` | `postToolUse` | 把你排队的消息送给 AI |
| `stop-hook.js` | `stop` | AI 提前收尾、网页对话却还在等时，把 AI 叫回来继续等（最多 6 次，`MCP_STOP_HOOK_MAX_RESUMES` 可调） |

不装钩子也能用（MCP 本体独立工作），但没有真实对话标题、排队消息送达和提前收尾兜底。

### 多个 Cursor 窗口

- 第一次用到聊天页时（比如 AI 第一次汇报），MCP 进程会在后台拉起一个独立的服务进程（`cursor-mcp-chat daemon`）占住端口；之后的窗口发现它已经在了，就直接连上去，不会再开新端口。
- 所有窗口的对话都在同一个页面里，回复发在哪都能送回对应窗口的 AI；关掉某个窗口不影响别的窗口，也不会丢掉正在等的回复。
- 没有对话在等、也没有聊天页开着时，后台服务空闲 10 分钟后自己退出（`MCP_DAEMON_IDLE_MINUTES` 调整，`0` = 常驻），下一次汇报会自动再拉起；日志在数据目录的 `daemon.log`。
- 升级后，后台服务发现自己是旧版本且没有对话在等，会自动换成新版；有对话在等时先继续用旧的，不会打断。
- 端口被**别的程序**占了：直接报错并告诉你是哪个进程，换一个端口或关掉它即可。

```bash
cursor-mcp-chat status          # 后台服务在不在、端口、等待中的对话数
cursor-mcp-chat stop            # 关掉后台服务（有对话在等回复时会拒绝，加 --force 强制）
```

### 等待与熔断

- `collect_feedback` 立即返回；`wait_feedback` 一次最多阻塞 20 分钟（`MCP_MAX_WAIT_SECONDS`，上限 3300），期间每 15 秒发一次 progress 心跳。Cursor 对单次工具调用有 120 秒的空闲超时，只有带 `progressToken` 的 progress 通知能续命（ping 不行），所以 `mcp.json` 的 `timeout` 要设成 `3600000`（`setup` 已经设好）。客户端没给 `progressToken` 时，服务端会自动把本次等待缩短到 100 秒内。
- 返回 `waiting` 是正常的，AI 应该立刻再调一次 `wait_feedback`。真正让对话提前结束的不是 Cursor 超时，而是模型在 `waiting` 之后自己收尾；一次挂得越久，模型被迫做决定的次数越少。兜底是 `stop` 钩子。
- **熔断**只有一个起点、一个终点：Cursor 干完活、汇报弹出网页的那一刻开始计时；你把回复成功发给 Cursor 后取消，下一次汇报再重新开始。页面上的点击、按键、滚动都不影响它，MCP 重启也不会重置（起点会落盘）。你 1 小时（`MCP_FUSE_IDLE_SECONDS`）没回复，才通知 AI 结束任务。倒计时显示在输入框的提示文字和右上角的「结束对话」按钮上。
- 聊天页在线时，会话到期会静默续期，最长 2 小时（`MCP_SESSION_HARD_CAP_SECONDS`）；之后变成 `timed_out` 并自动代答 `[待机]`，AI 用 `collect_feedback`（`work_summary` 填 `"."`，`title` 不变）开新会话继续。

---

## 聊天页功能

- **对话列表**：按 Cursor 对话分组，显示真实标题和状态（执行中 / 等你回复 / 已结束）；新汇报亮绿点；「⋯」菜单里可以重命名、删除。实时判断对话在 Cursor 里是否还活着，停了就提示去 Cursor 里发一条消息。
- **汇报显示**：Markdown 渲染、代码高亮、代码块一键复制；内容经过 DOMPurify 过滤。
- **回复**：文字、图片（粘贴或选择）、文件 / 文件夹路径（系统选择框，只传路径、不上传内容）。
- **排队区**：AI 干活期间写好的指令（文字 + 图片）先排队，点文字就能改，✕ 删除；AI 下次汇报时自动合并成一条回复，也可以点 ↑ 立即发出（Cursor 下一次调用工具时送达，被取走前能在聊天里「撤回」）；见上面「AI 干活的时候也能插话」。
- **结束对话**：AI 在等你时，右上角出现带倒计时的「结束对话」按钮，点击后二次确认。
- **新回复提醒**：标签页标题计数（`MCP-CHAT · N`）、标签页闪烁、提示音，以及系统通知。
- **断线也能看**：连不上服务时页面仍可翻看历史对话。
- **深浅色**：跟随系统、浅色、深色，在「设置」里切换，也可以关掉声音通知。
- **Cursor 额度与用量**：侧栏显示套餐额度；点开可以看今天 / 本周 / 本月的逐条用量。需要在「设置」里粘贴 Cursor 登录后的 `WorkosCursorSessionToken` Cookie（Cursor 后台的浏览器开发者工具 → Application → Cookies → cursor.com）。Token 只存在本机的数据目录里，只由后端发往 `cursor.com`；账号设置和用量接口仅接受本机网页访问。

**用量**——点侧栏的额度条打开，可切换今天 / 本周 / 本月：

<img src="docs/images/usage.png" alt="Cursor 用量弹窗：套餐额度和逐条用量明细" width="520">

**设置**——颜色模式、声音通知、Cursor Token：

<img src="docs/images/settings.png" alt="设置弹窗：颜色模式、声音通知和 Cursor Token" width="560">

**深色模式**——默认跟随系统：

![深色模式下的聊天页](docs/images/chat-dark.png)

---

## 配置参考

### 环境变量

都通过 `mcp.json` 的 `env` 传入，全部可选。

<details>
<summary>展开环境变量表</summary>

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `MCP_TRANSPORT_MODE` | `stdio` | `stdio`：Cursor 拉起子进程（`setup` 写入）；`http`：独立进程，在 `/mcp` 暴露 Streamable HTTP，`mcp.json` 用 `url` 连接 |
| `MCP_WEB_PORT` | `18053` | 聊天页端口（固定，被别的程序占用时报错，不会换端口） |
| `MCP_DAEMON_IDLE_MINUTES` | `10` | 后台服务在没有对话等回复、没有聊天页打开时，空闲多久自动退出；`0` = 常驻 |
| `MCP_SERVER_HOST` / `MCP_SERVER_BASE_URL` | `127.0.0.1` / 自动 | 监听地址（默认只有本机能访问；设成 `0.0.0.0` 等非本机地址即对外开放，**聊天页没有登录保护**）/ 反代时的对外地址（设置后同样视为对外开放） |
| `MCP_DIALOG_TIMEOUT` | `60000` | 会话超时（秒，10 ~ 60000；实际不会低于熔断线，见 `MCP_FUSE_IDLE_SECONDS`） |
| `MCP_MAX_WAIT_SECONDS` / `MCP_MIN_WAIT_SECONDS` | `1200` / 等于上限 | `wait_feedback` 单次最长 / 最短挂起秒数（上限 3300；AI 传的 `wait_seconds` 比最短值小会被抬上去） |
| `MCP_SESSION_HARD_CAP_SECONDS` | `7200` | 聊天页在线时，会话静默续期的最长时间 |
| `MCP_FUSE_IDLE_SECONDS` | `3600` | 熔断：你多久没回复就通知 AI 结束任务 |
| `MCP_STOP_HOOK_MAX_RESUMES` | `6` | `stop-hook` 单次最多把 AI 叫回来的次数 |
| `MCP_FEEDBACK_DATA_DIR` | 见下面「数据位置」 | 数据目录 |
| `MCP_FEEDBACK_CURSOR_DB` | 自动探测 | 手动指定 Cursor 的 `state.vscdb`（用来读对话标题） |
| `MCP_CORS_ORIGIN` / `MCP_MAX_FILE_SIZE` / `LOG_LEVEL` | 仅本机页面 / `10485760` / `info` | 额外放行的跨域来源（`*` 或逗号分隔的来源）、图片大小上限（字节）、日志级别 |
| `MCP_STDIO_DIAG` | 关 | 设为 `1` 时把 stdio 通信记进系统临时目录的 `mcp-stdio-diag-<pid>.log`（仅排查传输问题用，内容含回复文字，不会自动清理） |
| `MCP_HOOK_DEBUG` | 关 | 设为 `1` 时钩子往数据目录写调试日志（永不写 stdout） |

</details>

### 命令行

```bash
cursor-mcp-chat                    # 启动（默认命令，Cursor 就是这样拉起的）
cursor-mcp-chat setup              # 一键接入 Cursor（见上）
cursor-mcp-chat test-feedback      # 创建一条测试汇报并打开聊天页
cursor-mcp-chat status             # 后台服务状态
cursor-mcp-chat stop               # 关闭后台服务（--force 强制）
cursor-mcp-chat start --web        # 只启动网页（常驻后台服务，不启动 MCP）
cursor-mcp-chat daemon             # 前台运行后台服务（一般不用手动运行，MCP 会自动拉起）
cursor-mcp-chat health             # 检查配置
cursor-mcp-chat config             # 显示当前配置
cursor-mcp-chat metrics            # 性能指标
```

没有执行 `npm link` 的话，把 `cursor-mcp-chat` 换成 `node dist/cli.js`。

### 数据位置

对话记录、排队指令、钩子路由都存在数据目录里：

- 从仓库运行（上面的安装方式）：仓库下的 `data/`（已被 git 忽略）。
- 通过 npm 全局安装：`~/.cursor-mcp-chat`（Windows：`%USERPROFILE%\.cursor-mcp-chat`），升级和卸载包都不会丢。
- 用 `MCP_FEEDBACK_DATA_DIR` 可以改到任意位置。

首次启用时，如果发现旧版本留下的 `~/.mcp-feedback-collector`，会整份复制过来（原目录保持不动，当作备份）。

### 常见问题

- **Settings → MCP 里是红色 / Error**：多半是 `node` 路径或仓库位置变了，重新运行一次 `cursor-mcp-chat setup`；另外检查 `args` 里有没有加 `--debug`。
- **聊天页打不开**：运行 `cursor-mcp-chat status` 看后台服务；端口被别的程序占用时它会告诉你是谁。
- **AI 没有走聊天页**：没有规则就不会主动调用工具，见 [让 AI 用起来](#让-ai-用起来)。
- **对话标题不是 Cursor 里的名字**：钩子没装上，或在 Windows 上既没有 Node.js ≥ 22.13 也没有 `sqlite3` 命令；此时会退回 AI 传的 `title`，功能不受影响。

### 平台说明

- **macOS**：已完整测试。
- **Windows**：
  - 读取 Cursor 真实对话标题需要 Node.js ≥ 22.13（自带 `node:sqlite`）或系统里有 `sqlite3` 命令；都没有时自动退回 AI 传的 `title`，功能不受影响。
  - 「+」菜单里的原生文件 / 文件夹选择框（PowerShell 实现）暂未在 Windows 上验证；选不了时可以直接粘贴路径。
  - `--sound` 仅 macOS 可用。

---

## 开发

```bash
git clone https://github.com/snoopy1024/cursor-mcp-chat.git && cd cursor-mcp-chat
npm install && npm run build
npm test
npm run dev                                  # tsx watch
node dist/cli.js setup --dry-run
node dist/cli.js setup --sound --max-guard   # 直接从源码目录接入 Cursor
```

代码按功能拆成小模块，改一个功能只需要动对应的文件夹：

```text
src/
├── cli.ts          命令行入口（start / setup / status / stop …）
├── server/         MCP 服务（mcp-server）、网页服务（web-server）、对话与状态（hub/）、接口（routes/）
├── daemon/         后台服务：固定端口、多窗口共用、空闲退出
├── hooks/          Cursor 钩子：claim / queued / stop
├── setup/          一键配置：改 mcp.json / hooks.json、规则模板
├── utils/          数据目录、图片处理、排队存储、端口检查等
└── static/         聊天页前端（原生 ES 模块）
    ├── js/core/      状态、通信、数据逻辑
    ├── js/widgets/   一个功能一个挂件（侧栏、输入框、排队区、用量弹窗 …）
    └── css/          每个挂件各自一份样式
hooks/              可选钩子脚本（响铃、MAX 成本拦截），不参与编译
```

`dist/` 提交在仓库里（这样用户装完依赖就能用），改完源码记得 `npm run build`。

---

## 致谢与来源

本项目站在前人的工作之上。下面按「怎么借鉴的」分类列出来源和许可证；没有用到其代码的项目，只标注为思路来源或同类项目。

### 代码来源（本项目是它的衍生作品）

**[sanshao85/mcp-feedback-collector-web](https://github.com/sanshao85/mcp-feedback-collector-web)** · MIT · © 2025 MCP Feedback Collector Team

本项目从它 v2.2.0 的代码起步（本仓库的首次提交就是导入这份代码），在此基础上：

- **沿用并改造**：MCP 服务入口与工具注册、stdio 输出保护、命令行骨架、配置加载、日志、会话与排队指令的存储、图片处理、性能监控、网页服务（Express + Socket.IO）。
- **整体重写**：聊天界面（改为模块化的原生 ES 挂件）、端口与进程管理（改为固定端口 + 常驻后台服务）。
- **新增**：Cursor 钩子、`setup` 一键配置、排队与实时送达、对话状态判断、Cursor 额度 / 用量面板、可选钩子等。
- **移除**：AI 对话与图片转文字（需要 API Key）、Windows 服务脚本、大批旧文档。

原版权与许可声明原样保留在 [LICENSE](LICENSE)。

### 思路来源（未使用其代码）

**[noopstudios/interactive-feedback-mcp](https://github.com/noopstudios/interactive-feedback-mcp)** · MIT · © 2024 Fábio Ferreira

「让 AI 在收尾前反复调用反馈工具，直到用户的反馈为空才结束」这套用法和提示词写法，在它的 README 里就已经给出，上游项目与本项目沿用了同一思路。

### 随仓库分发的第三方代码

位于 `src/static/vendor/`，文件头部保留了原作者的版权与许可声明：

| 名称 | 版本 | 许可证 | 用途 |
| --- | --- | --- | --- |
| [highlight.js](https://github.com/highlightjs/highlight.js)（含自带的 GitHub 亮 / 暗主题） | 11.12.0 | BSD-3-Clause | 代码块高亮 |
| [marked](https://github.com/markedjs/marked) | 18.3.0 | MIT | Markdown 解析 |
| [DOMPurify](https://github.com/cure53/DOMPurify) | 3.5.0 | Apache-2.0 或 MPL-2.0（双许可） | 渲染前过滤 HTML，防 XSS |

### 运行时依赖

[`@modelcontextprotocol/sdk`](https://github.com/modelcontextprotocol/typescript-sdk)、Express、Socket.IO（含 engine.io）、Commander、Helmet、cors、compression、Jimp、open、dotenv、find-free-port、tslib，均为宽松许可（MIT / ISC / BSD-2-Clause / 0BSD），完整清单见 [`package.json`](package.json)。它们在安装时由 npm 获取，不随仓库分发。

### 同类项目（仅用于对比）

上面「对比一览」里的 interactive-feedback-mcp、mcp-feedback-enhanced、interactive-mcp：本项目没有使用它们的代码，对比只依据它们公开的 README。

### 商标

Cursor 是 Anysphere, Inc. 的商标。本项目是独立的第三方工具，与 Cursor / Anysphere 没有隶属或背书关系；界面中使用 Cursor 的图标，仅用于标示它连接的应用。

如果你发现遗漏了应当致谢的项目，欢迎提 issue。

---

## 许可证

[MIT](LICENSE)。本项目是 [sanshao85/mcp-feedback-collector-web](https://github.com/sanshao85/mcp-feedback-collector-web)（MIT，© 2025 MCP Feedback Collector Team）的衍生作品，原版权与许可声明原样保留在 `LICENSE`。
