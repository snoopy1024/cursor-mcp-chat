import { PendingInstruction } from '../utils/pending-instruction-store.js';
import type { HookPayload } from './hook-io.js';
export interface InjectResult {
    output: Record<string, unknown>;
    taken: PendingInstruction[];
}
export declare function buildContext(items: readonly PendingInstruction[]): string;
export declare function injectQueued(payload: HookPayload): InjectResult;
//# sourceMappingURL=inject-queued.d.ts.map