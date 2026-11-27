/**
 * 聊天页使用的对话线程 REST 接口
 */
import express from 'express';
import { HubService } from '../hub/hub-service.js';
import type { ImageData } from '../../types/index.js';
type ProcessImages = (images: ImageData[]) => Promise<ImageData[]>;
export declare function registerThreadRoutes(app: express.Application, hub: HubService, onHumanActivity: (threadId?: string) => void, processImages: ProcessImages, 
/** 排队指令存好之后：对话其实已经在等回复了就直接送过去（见 WebServer.deliverQueuedToWaiting） */
onQueued?: (threadId: string) => void): void;
export {};
