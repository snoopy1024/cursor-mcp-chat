/**
 * 聊天页「文件 / 文件夹路径」附件用的接口：
 *   POST /api/paths/stat   核对一批路径存不存在、是文件还是文件夹（粘贴 / 拖入的路径先问一遍，别把普通文字当路径）
 *   POST /api/paths/pick   在服务所在的电脑上弹出系统选择框，返回选中的路径
 *
 * 两个接口都会碰这台电脑的文件系统，而服务默认监听 0.0.0.0，所以只允许本机（回环地址）调用。
 */
import express from 'express';
import { type PickKind } from '../../utils/native-picker.js';
/** 一次最多带几个路径：前端 core/path-refs.js 里有同样的数字，改的时候两边一起改 */
export declare const MAX_PATHS_PER_MESSAGE = 20;
export declare function isLoopbackAddress(addr: string | undefined): boolean;
export interface PathRouteDeps {
    /** 弹框选路径（测试时注入替身） */
    pick?: (kind: PickKind) => Promise<string[]>;
}
export declare function registerPathRoutes(app: express.Application, deps?: PathRouteDeps): void;
//# sourceMappingURL=paths.d.ts.map