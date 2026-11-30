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
| `--sound` | 额外装「AI 调 `collect_feedback` 前响一声」钩子（仅 macOS，见下面「可选钩子」） |
| `--max-guard` | 额外装「开着 MAX / 高成本模式时拦截」钩子（需要 Python 3，见下面「可选钩子」） |
| `--dry-run` | 只显示结果，不写任何文件 |
| `--remove` | 撤销 `setup` 写入的配置（只动本应用的条目，可选钩子一并撤掉） |
| `--cursor-dir <path>` | Cursor 配置目录（默认 `~/.cursor`） |

升级：`npm update -g cursor-mcp-chat`，路径没变不用重新 `setup`；换了 Node 版本（nvm 等）后重新运行一次 `setup`。
卸载：`cursor-mcp-chat setup --remove && npm uninstall -g cursor-mcp-chat`。

> 为什么要全局安装、不用 `npx`：钩子需要一个稳定的文件路径，`npx` 的缓存会被清理，`setup` 在 `npx` 里运行时会拒绝并提示先全局安装。

## 它由三部分组成

- **MCP 服务**：给 AI 4 个工具：`collect_feedback`（汇报并开会话）、`wait_feedback`（等你回复）、`poll_feedback`（立即查询）、`check_pending_instructions`（取走你提前排好的指令）。
- **网页聊天页**：由一个常驻的后台服务提供，**端口固定（默认 18053），全机只有这一个**；各个 Cursor 窗口里的 MCP 进程自己不监听端口，只把工具调用转给它（见下面「多个 Cursor 窗口」）。
- **Cursor 钩子**：

  | 钩子 | 事件 | 作用 |
  | --- | --- | --- |
  | `claim-hook.js` | `beforeMCPExecution`（匹配 `collect_feedback`） | 读出 Cursor 对话标题，聊天页显示真实标题，并区分同时开着的多个对话 |
  | `queued-hook.js` | `postToolUse` | 把你排队的消息送给 AI |
  | `stop-hook.js` | `stop` | AI 提前收尾、网页对话却还在等时，把 AI 叫回来继续等 |

不装钩子也能用（MCP 本体独立工作），但没有真实对话标题、排队消息送达和提前收尾兜底。

## 可选钩子

脚本都在仓库的 `hooks/` 下（每个钩子一个文件夹，不参与编译，随包发布）。`setup` 把它们的**绝对路径**写进 `hooks.json`，由 Cursor 直接调用——所以项目目录移动或改名后，要重新运行一次 `setup`。默认不装，需要时加选项：

| 选项 | 目录 | 事件 | 作用 |
| --- | --- | --- | --- |
| `--sound` | `hooks/feedback-sound/` | `beforeMCPExecution`（匹配 `collect_feedback`） | AI 要汇报时响一声；换铃声就覆盖同目录的 `feedback-ding.mp3` |
| `--max-guard` | `hooks/max-guard/` | `beforeSubmitPrompt`、`beforeMCPExecution` | 对话开着 MAX 模式、或模型在你的套餐里只能以 MAX 运行时拦截，避免按 token 计费；读不到状态或出任何错都放行；日志在数据目录的 `max-guard.log`（只记模型和决定，不记提示词和工具入参） |

重复运行 `setup`（比如换了 Node 版本）不会删掉已装的可选钩子；要刷新它们写进去的路径，带上同样的选项再运行一次。`--remove` 会连它们一起撤掉。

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

每个 Cursor 窗口会各自拉起一个 MCP 进程，但**聊天页只有一个地址：`http://localhost:18053`**（`MCP_WEB_PORT` 可改）。

- 第一个 MCP 进程启动时，会在后台拉起一个独立的服务进程（`cursor-mcp-chat daemon`）占住这个端口；之后的窗口发现它已经在了，就直接连上去，不会再开新端口，也不会换到 `18054`。
- 所有窗口的对话都在同一个页面里，回复发在哪都能送回对应窗口的 AI。窗口里的 MCP 进程只做转发，所以关掉某个窗口不影响别的窗口，也不会丢掉正在等的回复。
- 没有对话在等、也没有聊天页开着时，后台服务空闲 10 分钟后自己退出（`MCP_DAEMON_IDLE_MINUTES` 调整，`0` = 常驻）；下一次汇报会自动再拉起。它的日志在数据目录的 `daemon.log`。
- 升级包之后，后台服务发现自己是旧版本且没有对话在等，会自动换成新版；有对话在等时先继续用旧的，不会打断。
- 端口被**别的程序**占了：直接报错并告诉你是哪个进程，**不会换端口、也不会去结束它**。换一个端口或关掉它即可。
- 从旧版本升级：旧版的服务是嵌在 MCP 进程里的，不认识新的转发方式，会报「请完全退出并重新打开 Cursor」——重启一次 Cursor 即可。

```bash
cursor-mcp-chat status          # 看后台服务在不在、端口、等待中的对话数
cursor-mcp-chat stop            # 关掉后台服务（有对话在等回复时会拒绝，加 --force 强制）
```

## 数据位置

npm 安装版把对话记录、排队指令、钩子路由都存在 **`~/.cursor-mcp-chat`**（Windows：`%USERPROFILE%\.cursor-mcp-chat`），升级和卸载包都不会丢。可用 `MCP_FEEDBACK_DATA_DIR` 改位置。

## 设置与 Cursor 额度

侧栏从上到下分三段，都不是卡片，段与段之间是通栏分隔线：顶部是 logo、连接状态和 Cursor 额度，中间是「最近」对话列表，底部固定着「设置」入口。「设置」里可以选择跟随系统、浅色或深色，也可以开启或关闭标签页声音通知。颜色模式与通知设置会记在当前浏览器中。

用本机的 `http://localhost:18053` 打开反馈页，点侧栏顶部的「Cursor 额度」一行（还没配置 Token 时它显示「点击添加 Token」），会直接打开「设置」并展开 Token 输入框；也可以在「设置」的 Cursor 账号区点「添加 Token」。粘贴 Cursor 登录后的 `WorkosCursorSessionToken` Cookie 值，验证成功后会自动保存。Cookie 可以在 Cursor 后台的浏览器开发者工具中找到（Application → Cookies → cursor.com）。

侧栏的额度一行只显示已用 / 总额和进度条（剩余次数、重置日期在弹窗里看）。没有请求次数上限的套餐按 Cursor 返回的用量百分比显示。点击这一行打开「Cursor 用量」弹窗：顶部是套餐额度面板（已用 / 总额、剩余、重置日期和进度条，用掉 80% 变黄、95% 变红）；下面可切换今天 / 本周 / 本月（中国时间），右边汇总这个范围的「N 次 · X Tokens」，汇总后面的刷新图标会同时刷新额度和明细；再往下是逐条明细，滚动到底会继续加载。

账号设置和用量接口仅接受本机网页访问。Token 保存在项目的数据目录中，只由后端发往 `cursor.com`。在设置中可以替换或移除。

## 环境变量

都通过 `mcp.json` 的 `env` 传入，全部可选。

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `MCP_TRANSPORT_MODE` | `stdio` | `stdio`：Cursor 拉起子进程（`setup` 写入）；`http`：独立进程，在 `/mcp` 暴露 Streamable HTTP，`mcp.json` 用 `url` 连接 |
| `MCP_WEB_PORT` | `18053` | 聊天页端口（固定，被别的程序占用时报错，不会换端口） |
| `MCP_DAEMON_IDLE_MINUTES` | `10` | 后台服务在没有对话等回复、没有聊天页打开时，空闲多久自动退出；`0` = 常驻 |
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
cursor-mcp-chat start --web     # 只启动网页（常驻后台服务，不启动 MCP）
cursor-mcp-chat daemon          # 前台运行后台服务（一般不用手动运行，MCP 会自动拉起）
cursor-mcp-chat status          # 后台服务状态
cursor-mcp-chat stop            # 关闭后台服务（--force 强制）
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
node dist/cli.js setup --sound --max-guard   # 直接从源码目录接入 Cursor（配置里写的是这个目录的路径，移动目录后重新运行）
```

前端是 `src/static/js` 下的原生 ES 模块（`core/` + `widgets/`，每个挂件各自的 CSS 在 `src/static/css`）。`dist/` 提交在仓库里，改完源码记得 `npm run build`。源码目录运行时数据放在项目下的 `data/`（已被 git 忽略）。

## 来源与许可

MIT。基于 [sanshao85/mcp-feedback-collector-web](https://github.com/sanshao85/mcp-feedback-collector-web)（MIT）二次开发，原版权声明保留在 `LICENSE`。
