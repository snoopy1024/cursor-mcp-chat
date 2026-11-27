/**
 * 聊天页使用的对话线程 REST 接口
 */
import express from 'express';
import { HubService } from '../hub/hub-service.js';
import type { ImageData } from '../../types/index.js';
type ProcessImages = (images: ImageData[]) => Promise<ImageData[]>;
export declare function registerThreadRoutes(app: express.Application, hub: HubService, onHumanActivity: (threadId?: string) => void, processImages: ProcessImages): void;
export {};
//# sourceMappingURL=threads.d.ts.map