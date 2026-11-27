import { HookPayload } from './hook-io.js';
import { type ResumeOutput } from './resume-decision.js';
/** 钩子命令行里的 --tool-prefix <mcp 名字>（setup 写入）；只接受安全字符，其他一律当没传 */
export declare function toolPrefixFromArgs(argv?: readonly string[]): string;
export declare function resumeFor(payload: HookPayload, now?: number): ResumeOutput | null;
