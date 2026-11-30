#!/usr/bin/env node
/**
 * cursor-mcp-chat - CLI入口
 */
// ============================================================
// CRITICAL: stdio-bootstrap 必须是第一个 import，在所有库加载前锁 stdout
// ============================================================
import { STDIO_BOOTSTRAP_ACTIVE } from './utils/stdio-bootstrap.js';
import { program } from 'commander';
import { getConfig, displayConfig } from './config/index.js';
import { logger } from './utils/logger.js';
import { MCPServer } from './server/mcp-server.js';
import { APP_NAME, DEFAULT_WEB_PORT, MCPError } from './types/index.js';
import { SetupError, runSetup } from './setup/run-setup.js';
import { VERSION } from './version.js';
import { defaultIdleExitMs, runDaemon } from './daemon/run-daemon.js';
import { ensureDaemon } from './daemon/launcher.js';
import { printDaemonStatus, stopDaemon } from './daemon/cli-commands.js';
// 在最开始检测MCP模式并设置日志级别
// 改进的MCP模式检测：检查多个条件
const isMCPMode = STDIO_BOOTSTRAP_ACTIVE ||
    !process.stdin.isTTY ||
    process.env['NODE_ENV'] === 'mcp' ||
    process.argv.includes('--mcp-mode');
if (isMCPMode) {
    logger.disableColors();
    logger.setLevel('silent');
}
/**
 * 显示欢迎信息
 */
function showWelcome() {
    console.log('cursor-mcp-chat v' + VERSION);
    console.log('给 Cursor 用的 MCP 反馈聊天页\n');
}
/**
 * 启动MCP服务器
 */
async function startMCPServer(options) {
    try {
        // 加载配置
        const config = getConfig();
        if (!isMCPMode) {
            // 交互模式：显示欢迎信息和设置日志级别
            showWelcome();
            logger.setLevel(config.logLevel);
        }
        // 应用命令行参数
        if (options.port) {
            config.webPort = options.port;
        }
        // 设置调试模式（仅在非MCP模式下）
        if (!isMCPMode && (options.debug || process.env['LOG_LEVEL'] === 'debug')) {
            config.logLevel = 'debug';
            // 启用文件日志记录
            logger.enableFileLogging();
            logger.setLevel('debug');
            logger.debug('🐛 调试模式已启用，日志将保存到文件');
        }
        // 显示配置信息
        if (logger.getLevel() === 'debug') {
            displayConfig(config);
            console.log('');
        }
        if (options.web) {
            // 仅Web模式：在前台运行聊天页后台服务（和自动拉起的后台是同一个东西，只是不会空闲退出）
            logger.info('启动Web模式...');
            if (!(await runDaemon(config, { idleExitMs: 0 })))
                process.exit(0);
            return;
        }
        // 完整MCP模式：本进程不监听端口，聊天页由后台服务持有，第一次用到时自动拉起
        logger.info('启动MCP服务器...');
        await new MCPServer(config).start();
    }
    catch (error) {
        if (error instanceof MCPError) {
            logger.error(`MCP错误 [${error.code}]: ${error.message}`);
            if (error.details) {
                logger.debug('错误详情:', error.details);
            }
        }
        else if (error instanceof Error) {
            logger.error('启动失败:', error.message);
            logger.debug('错误堆栈:', error.stack);
        }
        else {
            logger.error('未知错误:', error);
        }
        process.exit(1);
    }
}
/**
 * 显示健康检查信息
 */
async function healthCheck() {
    try {
        const config = getConfig();
        console.log('配置验证通过');
        console.log(`Web端口: ${config.webPort}`);
        console.log(`超时时间: ${config.dialogTimeout}秒`);
        // TODO: 添加更多健康检查项
        // - 端口可用性检查
        // - API连接测试
        // - 依赖项检查
    }
    catch (error) {
        if (error instanceof MCPError) {
            console.error(`配置错误 [${error.code}]: ${error.message}`);
        }
        else {
            console.error('健康检查失败:', error);
        }
        process.exit(1);
    }
}
// 配置CLI命令
program
    .name(APP_NAME)
    .description('给 Cursor 用的 MCP 反馈聊天页')
    .version(VERSION);
// 主命令 - 启动服务器
program
    .command('start', { isDefault: true })
    .description('启动 MCP 服务和聊天页')
    .option('-p, --port <number>', '指定Web服务器端口', parseInt)
    .option('-w, --web', '仅启动Web模式（不启动MCP服务器）')
    .option('-d, --debug', '启用调试模式（显示详细的MCP通信日志）')
    .option('--mcp-mode', '强制启用MCP模式（用于调试）')
    .action(startMCPServer);
// 健康检查命令
program
    .command('health')
    .description('检查配置和系统状态')
    .action(healthCheck);
// 配置显示命令
program
    .command('config')
    .description('显示当前配置')
    .action(() => {
    try {
        const config = getConfig();
        displayConfig(config);
    }
    catch (error) {
        console.error('配置加载失败:', error);
        process.exit(1);
    }
});
// 聊天页后台服务：聊天页端口的唯一持有者。一般不用手动运行——MCP 进程第一次用到时会自动拉起它
program
    .command('daemon')
    .description('运行聊天页后台服务（唯一占用聊天页端口的进程；MCP 进程需要时会自动拉起，不用手动运行）')
    .option('-p, --port <number>', '聊天页端口', (v) => parseInt(v, 10))
    .option('--idle-minutes <number>', '空闲多少分钟后自动退出（0 = 常驻；默认 10，或用 MCP_DAEMON_IDLE_MINUTES）', (v) => parseFloat(v))
    .action(async (options) => {
    try {
        const config = getConfig();
        if (options.port)
            config.webPort = options.port;
        // 后台的输出已经被重定向到数据目录里的 daemon.log
        logger.setLevel(config.logLevel);
        logger.disableColors();
        const idleExitMs = options.idleMinutes !== undefined && options.idleMinutes >= 0
            ? Math.floor(options.idleMinutes * 60_000)
            : defaultIdleExitMs();
        // false = 端口上已经有一个后台服务在跑（并发拉起时输了），本进程无事可做
        if (!(await runDaemon(config, { idleExitMs })))
            process.exit(0);
    }
    catch (error) {
        if (error instanceof MCPError) {
            logger.error(`后台服务启动失败 [${error.code}]: ${error.message}`);
        }
        else {
            logger.error('后台服务启动失败:', error);
        }
        process.exit(1);
    }
});
program
    .command('status')
    .description('查看聊天页后台服务的状态')
    .action(async () => {
    try {
        await printDaemonStatus(getConfig());
    }
    catch (error) {
        console.error('查询失败:', error.message);
        process.exit(1);
    }
});
program
    .command('stop')
    .description('关闭聊天页后台服务（有对话在等回复时会拒绝；下次 AI 用到聊天页时会自动重新拉起）')
    .option('--force', '即使有对话正在等回复也关闭（这些对话会中断）')
    .action(async (options) => {
    try {
        if (!(await stopDaemon(getConfig(), options.force === true)))
            process.exit(1);
    }
    catch (error) {
        console.error('关闭失败:', error.message);
        process.exit(1);
    }
});
// 性能监控命令
program
    .command('metrics')
    .description('显示性能监控指标')
    .option('-f, --format <format>', '输出格式 (json|text)', 'text')
    .action(async (options) => {
    try {
        showWelcome();
        const config = getConfig();
        logger.setLevel('error'); // 减少日志输出
        // 指标在后台服务里：没有就拉起
        const { port } = await ensureDaemon(config);
        if (options.format === 'json') {
            const metrics = await (await fetch(`http://127.0.0.1:${port}/api/metrics`)).json();
            console.log(JSON.stringify(metrics, null, 2));
        }
        else {
            console.log(await (await fetch(`http://127.0.0.1:${port}/api/performance-report`)).text());
        }
    }
    catch (error) {
        logger.error('性能监控失败:', error);
        process.exit(1);
    }
});
// 一键接入 Cursor：写 mcp.json / hooks.json（可选生成规则文件）
program
    .command('setup')
    .description('一键配置 Cursor：写入 ~/.cursor 下的 mcp.json 和 hooks.json（改之前会备份）')
    .option('--port <number>', `聊天页端口（默认 ${DEFAULT_WEB_PORT}）`, (v) => parseInt(v, 10))
    .option('--rule', '同时在当前目录生成 .cursor/rules 规则文件（让 AI 每次都走聊天页）')
    .option('--sound', '额外安装钩子：AI 调 collect_feedback 前响一声（仅 macOS）')
    .option('--max-guard', '额外安装钩子：Cursor 开着 MAX / 高成本模式时拦截提问和 MCP 调用（需要 Python 3）')
    .option('--remove', '撤销 setup 写入的配置（核心钩子和可选钩子都会撤掉）')
    .option('--dry-run', '只显示结果，不写任何文件')
    .option('--cursor-dir <path>', 'Cursor 配置目录（默认 ~/.cursor）')
    .action((options) => {
    try {
        const changes = runSetup({
            ...(options.port ? { port: options.port } : {}),
            ...(options.cursorDir ? { cursorDir: options.cursorDir } : {}),
            ...(options.rule ? { ruleDir: process.cwd() } : {}),
            ...(options.sound ? { sound: true } : {}),
            ...(options.maxGuard ? { maxGuard: true } : {}),
            remove: !!options.remove,
            dryRun: !!options.dryRun
        });
        const label = { created: '新建', updated: '更新', unchanged: '没有变化', removed: '已移除', skipped: '跳过' };
        console.log(options.remove ? '已撤销本应用在 Cursor 里的配置：' : '已配置 Cursor：');
        for (const c of changes) {
            console.log(`  ${label[c.status] ?? c.status}  ${c.file}${c.note ? '  ' + c.note : ''}`);
            if (c.backup)
                console.log(`        原文件已备份：${c.backup}`);
        }
        if (!options.remove) {
            console.log('\n下一步：');
            console.log('  1. 完全退出并重新打开 Cursor（或在 Settings → MCP 里刷新）');
            if (!options.rule) {
                console.log('  2. 让 AI 用起来：在你的项目目录运行 `' + APP_NAME + ' setup --rule` 生成规则文件，');
                console.log('     或把规则贴到 Cursor Settings → Rules（规则全文见 README）');
            }
            console.log(`  ${options.rule ? 2 : 3}. 聊天页：http://localhost:${options.port || DEFAULT_WEB_PORT}`);
        }
    }
    catch (error) {
        console.error(error instanceof SetupError ? error.message : `配置失败: ${error.message}`);
        process.exit(1);
    }
});
// 测试MCP工具函数命令
program
    .command('test-feedback')
    .description('测试collect_feedback工具函数')
    .option('-m, --message <message>', '测试工作汇报内容', '这是一个测试工作汇报，用于验证collect_feedback功能是否正常工作。')
    .option('-t, --timeout <seconds>', '会话超时时间（秒）', '30')
    .action(async (options) => {
    try {
        showWelcome();
        const config = getConfig();
        logger.setLevel(config.logLevel);
        logger.info('开始测试collect_feedback工具函数...');
        // 聊天页在后台服务里：没有就拉起（和 AI 实际用到的是同一个）
        const { port } = await ensureDaemon(config);
        // 创建测试会话
        logger.info('创建测试会话...');
        const timeoutSeconds = parseInt(options.timeout) || 30;
        const testParams = {
            work_summary: options.message,
            timeout_seconds: timeoutSeconds
        };
        try {
            const response = await fetch(`http://127.0.0.1:${port}/api/test-session`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(testParams)
            });
            const result = await response.json();
            if (result.success) {
                logger.info('测试会话创建成功');
                logger.info(`会话ID: ${result.session_id}`);
                logger.info(`反馈页面: ${result.feedback_url}`);
                // 自动打开浏览器
                try {
                    const open = await import('open');
                    await open.default(result.feedback_url);
                    logger.info('浏览器已自动打开反馈页面');
                }
                catch (error) {
                    logger.warn('无法自动打开浏览器，请手动访问上述URL');
                }
                logger.info('现在您可以在浏览器中测试完整的反馈流程');
                logger.info(`会话将在 ${timeoutSeconds} 秒后超时`);
            }
            else {
                logger.error('测试会话创建失败:', result.error);
            }
        }
        catch (error) {
            logger.error('创建测试会话时出错:', error);
        }
        // 后台服务是独立进程，会话在它那里等着，本命令不用一直挂着
    }
    catch (error) {
        logger.error('测试失败:', error);
        if (error instanceof Error) {
            logger.error('错误详情:', error.message);
            logger.error('错误堆栈:', error.stack);
        }
        process.exit(1);
    }
});
// 解析命令行参数
program.parse();
