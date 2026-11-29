/**
 * 聊天页「文件 / 文件夹路径」附件用的接口：
 *   POST /api/paths/stat   核对一批路径存不存在、是文件还是文件夹（粘贴 / 拖入的路径先问一遍，别把普通文字当路径）
 *   POST /api/paths/pick   在服务所在的电脑上弹出系统选择框，返回选中的路径
 *
 * 两个接口都会碰这台电脑的文件系统，所以只允许本机（回环地址）调用——即使用户把服务开放到了别的地址，这里仍然拦着。
 */

import express from 'express';
import { statPaths, type PathInfo } from '../../utils/path-info.js';
import { pickPaths, PickerUnsupportedError, type PickKind } from '../../utils/native-picker.js';
import { logger } from '../../utils/logger.js';

/** 一次最多带几个路径：前端 core/path-refs.js 里有同样的数字，改的时候两边一起改 */
export const MAX_PATHS_PER_MESSAGE = 20;

export function isLoopbackAddress(addr: string | undefined): boolean {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

export interface PathRouteDeps {
  /** 弹框选路径（测试时注入替身） */
  pick?: (kind: PickKind) => Promise<string[]>;
}

const loopbackOnly: express.RequestHandler = (req, res, next) => {
  if (isLoopbackAddress(req.socket.remoteAddress)) return next();
  res.status(403).json({ success: false, error: '这个功能只允许在运行服务的电脑上使用' });
};

export function registerPathRoutes(app: express.Application, deps: PathRouteDeps = {}): void {
  const pick = deps.pick ?? ((kind: PickKind) => pickPaths(kind));
  let picking = false; // 同一时间只弹一个选择框

  app.use('/api/paths', loopbackOnly);

  app.post('/api/paths/stat', (req, res) => {
    const raw: unknown = req.body?.paths;
    if (!Array.isArray(raw)) {
      res.status(400).json({ success: false, error: '缺少 paths' });
      return;
    }
    res.json({ success: true, items: statPaths(raw) });
  });

  app.post('/api/paths/pick', async (req, res) => {
    const kind: unknown = req.body?.kind;
    if (kind !== 'file' && kind !== 'folder') {
      res.status(400).json({ success: false, error: 'kind 只能是 file 或 folder' });
      return;
    }
    if (picking) {
      res.status(409).json({ success: false, error: '选择框已经打开了，请先在弹出的窗口里操作' });
      return;
    }
    picking = true;
    try {
      const picked = await pick(kind);
      const items: PathInfo[] = statPaths(picked.slice(0, MAX_PATHS_PER_MESSAGE)).filter((i) => i.exists);
      res.json({ success: true, cancelled: picked.length === 0, items });
    } catch (e) {
      if (e instanceof PickerUnsupportedError) {
        res.status(501).json({ success: false, error: `${e.message}。请直接把路径粘贴进输入框` });
        return;
      }
      logger.warn(`弹出选择框失败: ${(e as Error).message}`);
      res.status(500).json({ success: false, error: `弹出选择框失败：${(e as Error).message}` });
    } finally {
      picking = false;
    }
  });
}
