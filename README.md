# cursor-mcp-chat

给 Cursor 用的 MCP 反馈聊天页。AI 干完活不直接结束对话，而是把汇报推到一个网页聊天页，你在页面里回复，AI 收到后继续干活——一次请求里可以来回很多轮。

- 要求：Cursor、Node.js ≥ 18、macOS 或 Windows
- 源码与问题反馈：[snoopy1024/cursor-mcp-chat](https://github.com/snoopy1024/cursor-mcp-chat)
- 聊天页：按 Cursor 对话分组的对话列表；回复支持文字、图片、文件 / 文件夹路径；AI 还在干活时发的消息会排队，下一次工具调用后自动送达

## 快速开始

```bash
npm install -g cursor-mcp-chat
cursor-mcp-chat setup
```

`setup` 会把本应用接进 Cursor：往 `~/.cursor/mcp.json` 加 MCP 服务，往 `~/.cursor/hooks.json` 加 3 个钩子（Windows 是 `%USERPROFILE%\.cursor`）。已有的内容原样保留，改之前会先备份成 `.bak-时间`，重复运行不会产生重复条目。

然后：

1. **完全退出并重新打开 Cursor**（或在 Settings → MCP 里刷新）。
2. **让 AI 用起来**：在你的项目目录运行 `cursor-mcp-chat setup --rule`，生成 `.cursor/rules/cursor-mcp-chat.mdc`（要求 AI 所有提问 / 汇报都走聊天页，并一直等到你回复为空才结束）。也可以把规则的内容贴到 Cursor Settings → Rules。
3. AI 第一次汇报时聊天页会自动打开，默认地址 `http://localhost:18053`。

| `setup` 选项 | 说明 |
| --- | --- |
| `--port <n>` | 聊天页端口（默认 18053） |
| `--rule` | 同时在当前目录生成规则文件（已存在不会覆盖） |
| `--dry-run` | 只显示结果，不写任何文件 |
| `--remove` | 撤销 `setup` 写入的配置（只动本应用的条目） |
| `--cursor-dir <path>` | Cursor 配置目录（默认 `~/.cursor`） |

升级：`npm update -g cursor-mcp-chat`，路径没变不用重新 `setup`；换了 Node 版本（nvm 等）后重新运行一次 `setup`。
卸载：`cursor-mcp-chat setup --remove && npm uninstall -g cursor-mcp-chat`。

> 为什么要全局安装、不用 `npx`：钩子需要一个稳定的文件路径，`npx` 的缓存会被清理，`setup` 在 `npx` 里运行时会拒绝并提示先全局安装。

## 它由三部分组成

- **MCP 服务**：给 AI 4 个工具：`collect_feedback`（汇报并开会话）、`wait_feedback`（等你回复）、`poll_feedback`（立即查询）、`check_pending_instructions`（取走你提前排好的指令）。
- **网页聊天页**：由 MCP 服务进程提供。
- **Cursor 钩子**：

  | 钩子 | 事件 | 作用 |
  | --- | --- | --- |
  | `claim-hook.js` | `beforeMCPExecution`（匹配 `collect_feedback`） | 读出 Cursor 对话标题，聊天页显示真实标题，并区分同时开着的多个对话 |
  | `queued-hook.js` | `postToolUse` | 把你排队的消息送给 AI |
  | `stop-hook.js` | `stop` | AI 提前收尾、网页对话却还在等时，把 AI 叫回来继续等 |

不装钩子也能用（MCP 本体独立工作），但没有真实对话标题、排队消息送达和提前收尾兜底。

## 手动配置（不用 `setup`）

先拿到安装路径：`npm root -g`。`mcp.json`：

```json
{
  "mcpServers": {
    "cursor-mcp-chat": {
      "command": "node 的绝对路径",
      "args": ["<npm root -g>/cursor-mcp-chat/dist/cli.js"],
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
    "beforeMCPExecution": [{ "command": "node 的绝对路径 <路径>/dist/hooks/claim-hook.js", "matcher": "collect_feedback", "timeout": 10 }],
    "postToolUse": [{ "command": "node 的绝对路径 <路径>/dist/hooks/queued-hook.js", "timeout": 10 }],
    "stop": [{ "command": "node 的绝对路径 <路径>/dist/hooks/stop-hook.js --tool-prefix cursor-mcp-chat", "timeout": 10, "loop_limit": 6 }]
  }
}
```

⚠️ `args` 里**不要加 `--debug`**：Cursor 要求 stdout 是纯净的 JSON，任何多余输出都会让 MCP 解析失败。调试请在命令行单独运行 `cursor-mcp-chat --debug`。`node` 要写绝对路径：从 Dock / 开始菜单启动的 Cursor 往往没有完整的 PATH。

## AI 代理使用手册（规则，必须遵守）

异步三件套：`collect_feedback` 立即返回 `session_id` → `wait_feedback` 阻塞等待（默认一次最多 20 分钟，期间自动发 progress 心跳）→ `poll_feedback` 立即查询。有聊天页在线时会话到期会静默续期（最长 `MCP_SESSION_HARD_CAP_SECONDS`，默认 2 小时），之后变为 `timed_out` 并自动代答 `[待机]`；熔断倒计时**只有一个起点、一个终点**：Cursor 执行完、汇报弹出网页的那一刻开始计时；用户成功把回复发给 Cursor 后倒计时取消，下一次汇报再重新开始。页面上的点击 / 按键 / 鼠标移动 / 滚动都不影响它，MCP 重启也不会重置（起点落盘）。用户 1 小时（`MCP_FUSE_IDLE_SECONDS`）没回复才通知 AI 结束任务，Cursor 之前执行了多久都不影响。倒计时合并在输入框的 placeholder 里：“继续回复 AI，57:40 后会自动结束对话”。

1. **提问、确认、汇报都走 `collect_feedback`**，不能只在聊天里问完就结束。
2. **结束前循环**：汇报 → 等回复 → 用户有内容就处理后再汇报 → 只有用户反馈为空（或明确说结束）才结束。
3. **`wait_feedback` 不要传 `wait_seconds`，直接调用**（默认一次挂 20 分钟，`MCP_MAX_WAIT_SECONDS` 可调，上限 3300；传的值比 `MCP_MIN_WAIT_SECONDS` 小会被服务端抬上去）。2026-11 在 Cursor 里的实测：单次工具调用有 120 秒空闲超时（`-32001`），只有带 `progressToken` 的 progress 通知能续命，ping 不行；单次调用总时长另有上限（跟 `mcp.json` 的 `timeout` 挂钩，300 秒配置下约 284 秒时被重发），所以 `mcp.json` 的 `timeout` 要设成 `3600000`。服务端会自动发 progress 心跳；若客户端没给 `progressToken`，会自动把本次等待缩短到 100 秒内。
4. **返回 `waiting` 是正常的，立刻再调一次 `wait_feedback`，不要写最终回答**：真正让对话提前结束的不是 Cursor 超时，而是模型自己在 `waiting` 之后收尾。一次挂得越久，模型被迫做决定的次数越少（1 小时只有 3 次）。兜底：`stop-hook.js` 在 AI 提前结束、网页对话却还在等时，会用 `followup_message` 把 AI 叫回来继续等。
5. **会话 `timed_out` 后**用 `collect_feedback` 开新会话继续，不要就此结束。
6. **每轮对话开始**先 `check_pending_instructions`，并 `poll_feedback` 上一个会话，防止漏掉迟到的回复。

## 多个 Cursor 窗口

每个 Cursor 窗口会各自拉起一个 MCP 进程。端口被另一个**还在正常响应的实例**占用时（比如另一个窗口），本进程不会动它，而是自动换到相邻的空闲端口，所以第二个窗口的聊天页地址会是 `18054` 之类（AI 汇报里会给出实际地址）。所有窗口共用同一个数据目录，列表里能看到各个窗口的对话；**回复请在该窗口汇报里给出的那个地址里发**。端口上只有答不上话的僵尸进程时才会清理后沿用。

## 数据位置

npm 安装版把对话记录、排队指令、钩子路由都存在 **`~/.cursor-mcp-chat`**（Windows：`%USERPROFILE%\.cursor-mcp-chat`），升级和卸载包都不会丢。可用 `MCP_FEEDBACK_DATA_DIR` 改位置。

## 环境变量

都通过 `mcp.json` 的 `env` 传入，全部可选。

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `MCP_TRANSPORT_MODE` | `stdio` | `stdio`：Cursor 拉起子进程（`setup` 写入）；`http`：独立进程，在 `/mcp` 暴露 Streamable HTTP，`mcp.json` 用 `url` 连接 |
| `MCP_WEB_PORT` | `18053` | 聊天页端口 |
| `MCP_FORCE_PORT` | `false` | `true`：只用 `MCP_WEB_PORT`，被占用且没开 `MCP_KILL_PORT_PROCESS` 就启动失败；`false`：被占用时按上一节的规则处理 |
| `MCP_KILL_PORT_PROCESS` / `MCP_CLEANUP_PORT_ON_START` | `false` / `true` | 仅 `MCP_FORCE_PORT=true` 时生效：是否强杀占用端口的进程 / 启动前是否先清理该端口 |
| `MCP_SERVER_HOST` / `MCP_SERVER_BASE_URL` | `127.0.0.1` / 自动 | 监听地址（默认只有本机能访问；设成 `0.0.0.0` 等非本机地址即对外开放，**聊天页没有登录保护**）/ 反代时的对外地址（设置后同样视为对外开放） |
| `MCP_DIALOG_TIMEOUT` | `60000` | 会话超时（秒，10 ~ 60000；实际不会低于熔断线，见 `MCP_FUSE_IDLE_SECONDS`） |
| `MCP_MAX_WAIT_SECONDS` / `MCP_MIN_WAIT_SECONDS` | `1200` / 等于上限 | `wait_feedback` 单次最长 / 最短挂起秒数（上限 3300） |
| `MCP_SESSION_HARD_CAP_SECONDS` | `7200` | 聊天页在线时，会话静默续期的最长时间 |
| `MCP_FUSE_IDLE_SECONDS` | `3600` | 熔断：你多久没回复就通知 AI 结束任务 |
| `MCP_STOP_HOOK_MAX_RESUMES` | `6` | `stop-hook` 单次最多把 AI 叫回来的次数 |
| `MCP_FEEDBACK_DATA_DIR` | `~/.cursor-mcp-chat` | 数据目录 |
| `MCP_FEEDBACK_CURSOR_DB` | 自动探测 | 手动指定 Cursor 的 `state.vscdb`（用来读对话标题） |
| `MCP_CORS_ORIGIN` / `MCP_MAX_FILE_SIZE` / `LOG_LEVEL` | 仅本机页面 / `10485760` / `info` | 额外放行的跨域来源（`*` 或逗号分隔的来源）、图片大小上限（字节）、日志级别 |
| `MCP_STDIO_DIAG` | 关 | 设为 `1` 时把 stdio 通信记进系统临时目录的 `mcp-stdio-diag-<pid>.log`（仅排查传输问题用，内容含回复文字，不会自动清理） |
| `MCP_HOOK_DEBUG` | 关 | 设为 `1` 时钩子往数据目录写调试日志（永不写 stdout） |

## 命令行

```bash
cursor-mcp-chat                 # 启动（默认命令，Cursor 就是这样拉起的）
cursor-mcp-chat setup           # 接入 Cursor（见上）
cursor-mcp-chat start --web     # 只启动网页，不启动 MCP
cursor-mcp-chat health          # 检查配置
cursor-mcp-chat config          # 显示当前配置
cursor-mcp-chat metrics         # 性能指标
cursor-mcp-chat test-feedback   # 创建一个测试会话
```

## 平台说明

- **macOS**：已完整测试。
- **Windows**：
  - 读取 Cursor 真实对话标题需要 Node.js ≥ 22.13（自带 `node:sqlite`）或系统里有 `sqlite3` 命令；都没有时自动退回 AI 传的 `title`，功能不受影响。
  - 「+」菜单里的原生文件 / 文件夹选择框（PowerShell 实现）暂未在 Windows 上验证；选不了时可以直接粘贴路径。

## 开发

```bash
git clone https://github.com/snoopy1024/cursor-mcp-chat.git && cd cursor-mcp-chat
npm install && npm run build
npm test
npm run dev            # tsx watch
node dist/cli.js setup --dry-run
```

前端是 `src/static/js` 下的原生 ES 模块（`core/` + `widgets/`，每个挂件各自的 CSS 在 `src/static/css`）。`dist/` 提交在仓库里，改完源码记得 `npm run build`。源码目录运行时数据放在项目下的 `data/`（已被 git 忽略）。

## 来源与许可

MIT。基于 [sanshao85/mcp-feedback-collector-web](https://github.com/sanshao85/mcp-feedback-collector-web)（MIT）二次开发，原版权声明保留在 `LICENSE`。
