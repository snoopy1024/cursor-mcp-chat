export type HookPayload = Record<string, unknown>;
/** 读取 Cursor 传来的 JSON。stdin 迟迟不关闭或内容损坏时返回空对象，绝不抛错 */
export declare function readHookPayload(): Promise<HookPayload>;
export declare function writeHookOutput(output: Record<string, unknown>): void;
//# sourceMappingURL=hook-io.d.ts.map