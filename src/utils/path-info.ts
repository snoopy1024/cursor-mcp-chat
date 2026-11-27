/**
 * 本地路径信息：聊天页把「文件 / 文件夹路径」当附件发给 AI 时，先问服务端这条路径存不存在、是文件还是文件夹。
 *
 * 浏览器拿不到本地文件的真实路径，所以路径只能来自：粘贴（Cursor 里「复制路径」）、拖入时带的 file:// 链接、
 * 或者服务端弹出的系统选择框（见 native-picker.ts）。这里负责把它们统一成绝对路径并核对。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

export interface PathInfo {
  /** 调用方传来的原文 */
  input: string;
  /** 规范化后的绝对路径（文件夹不带结尾斜杠）；规范化不了（相对路径等）时是空串 */
  path: string;
  exists: boolean;
  kind?: 'file' | 'folder';
  /** 文件大小（字节），文件夹没有 */
  size?: number;
}

/** 一次最多核对多少条，防止被当成扫盘接口 */
export const MAX_STAT_PATHS = 50;
const MAX_PATH_LEN = 1024;

const stripQuotes = (s: string): string => {
  const m = /^(['"])(.*)\1$/s.exec(s);
  return m ? m[2]! : s;
};

function fromFileUri(uri: string): string | null {
  try {
    const url = new URL(uri);
    if (url.protocol !== 'file:') return null;
    const p = decodeURIComponent(url.pathname);
    return /^\/[A-Za-z]:[\\/]/.test(p) ? p.slice(1) : p; // file:///C:/x -> C:/x
  } catch {
    return null;
  }
}

/**
 * 把用户贴来的一段路径文字整理成绝对路径：去引号、file:// 链接、~ 展开、去掉结尾斜杠。
 * 不是绝对路径（相对路径、普通句子）返回 null。
 */
export function normalizeInputPath(raw: string, home: string = os.homedir()): string | null {
  let p = stripQuotes(String(raw ?? '').trim());
  if (!p || p.length > MAX_PATH_LEN || p.includes('\0')) return null;

  if (/^file:\/\//i.test(p)) {
    const decoded = fromFileUri(p);
    if (!decoded) return null;
    p = decoded;
  }
  if (p === '~') p = home;
  else if (p.startsWith('~/') || p.startsWith('~\\')) p = path.join(home, p.slice(2));

  if (!path.isAbsolute(p)) return null;
  const normalized = path.normalize(p);
  const root = path.parse(normalized).root;
  return normalized.length > root.length ? normalized.replace(/[\\/]+$/, '') : normalized;
}

/** 终端里拖文件进来会把空格写成 `\ `：路径原样不存在时，再试一次去掉反斜杠的 */
const unescapeShell = (p: string): string => p.replace(/\\(.)/g, '$1');

function statNormalized(p: string): { kind: 'file' | 'folder'; size?: number } | null {
  try {
    const st = fs.statSync(p);
    if (st.isDirectory()) return { kind: 'folder' };
    if (st.isFile()) return { kind: 'file', size: st.size };
    return null; // 设备文件、socket 等不当附件
  } catch {
    return null;
  }
}

export function statPath(raw: string, home: string = os.homedir()): PathInfo {
  const input = String(raw ?? '');
  let normalized = normalizeInputPath(input, home);
  if (!normalized) return { input, path: '', exists: false };

  let hit = statNormalized(normalized);
  if (!hit && process.platform !== 'win32' && normalized.includes('\\')) {
    const alt = normalizeInputPath(unescapeShell(input), home);
    const altHit = alt ? statNormalized(alt) : null;
    if (alt && altHit) {
      normalized = alt;
      hit = altHit;
    }
  }
  if (!hit) return { input, path: normalized, exists: false };
  return { input, path: normalized, exists: true, kind: hit.kind, ...(hit.size !== undefined ? { size: hit.size } : {}) };
}

/** 批量核对（超过 MAX_STAT_PATHS 的部分直接丢掉） */
export function statPaths(raws: readonly unknown[], home: string = os.homedir()): PathInfo[] {
  return raws
    .slice(0, MAX_STAT_PATHS)
    .filter((r): r is string => typeof r === 'string')
    .map((r) => statPath(r, home));
}
