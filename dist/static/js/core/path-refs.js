// 文件 / 文件夹「路径附件」：路径不上传，只把绝对路径当文字交给 AI，由 AI 自己用 Read / ls 去看。
//
// 约定格式（附在消息文字最后）：
//
//   用户写的话
//
//   【附带路径，请用 Read / ls 工具查看】
//   - /Users/k/proj/src/app.ts
//   - /Users/k/proj/docs/          <- 文件夹以 / 结尾
//
// 这样回复、排队、钩子注入、stop 钩子的“漏收”提醒这几条通道都不用改（它们传的本来就是文字）；
// 网页显示消息时用 splitPaths 把这一段认出来，画成文件卡片，而不是一坨路径文字。
// 这个文件只有纯函数，没有 DOM，可以直接单测。

export const PATHS_HEADER = '【附带路径，请用 Read / ls 工具查看】';
/** 一条消息最多带几个路径。服务端 src/server/routes/paths.ts 里有同样的数字，改的时候两边一起改 */
export const MAX_PATHS = 20;
/** 排队指令的文字上限。服务端 src/utils/pending-instruction-store.ts 的 MAX_CONTENT_LEN 同值，超出会被截断（路径段在末尾，会丢） */
export const MAX_MESSAGE_CHARS = 4000;

const SEP = /[\\/]/;
const looksAbsolute = (p) => p.startsWith('/') || p === '~' || p.startsWith('~/') || /^[A-Za-z]:[\\/]/.test(p);

export function baseName(p) {
  const t = p.replace(/[\\/]+$/, '');
  return t.slice(Math.max(t.lastIndexOf('/'), t.lastIndexOf('\\')) + 1) || t || '/';
}

export function parentDir(p) {
  const t = p.replace(/[\\/]+$/, '');
  const i = Math.max(t.lastIndexOf('/'), t.lastIndexOf('\\'));
  if (i < 0) return '';
  return i === 0 ? '/' : t.slice(0, i);
}

/** 用户目录缩写成 ~，显示更短：/Users/k/Downloads -> ~/Downloads */
export function tildePath(p) {
  return p
    .replace(/^\/Users\/[^/]+(?=\/|$)/, '~')
    .replace(/^\/home\/[^/]+(?=\/|$)/, '~')
    .replace(/^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/, '~');
}

/** 目录太长时留开头和结尾、中间用 … 代替：~/a/b/…/y/z */
export function shortDir(dir, max = 36) {
  if (dir.length <= max) return dir;
  const parts = dir.split(SEP);
  if (parts.length <= 3) return `${dir.slice(0, max - 1)}…`;
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  const head = parts.slice(0, 2).join(sep);
  let tail = parts[parts.length - 1];
  for (let i = parts.length - 2; i >= 2; i--) {
    const next = `${parts[i]}${sep}${tail}`;
    if (head.length + next.length + 2 > max) break;
    tail = next;
  }
  return `${head}${sep}…${sep}${tail}`;
}

/** 一条路径附件：kind 是 'file' | 'folder'；path 是不带结尾斜杠的绝对路径 */
export function makeRef(path, kind) {
  const clean = path.length > 1 ? path.replace(/[\\/]+$/, '') : path;
  return { path: clean, kind, name: baseName(clean), dir: tildePath(parentDir(clean)) };
}

/** 把路径段接到消息文字后面；没有路径就原样返回 */
export function joinPaths(text, refs) {
  const body = (text || '').trim();
  if (!refs?.length) return body;
  const lines = refs.map((r) => `- ${r.path}${r.kind === 'folder' ? '/' : ''}`);
  return `${body ? `${body}\n\n` : ''}${PATHS_HEADER}\n${lines.join('\n')}`;
}

/** 把消息文字拆成 { body, refs }：末尾有约定格式的路径段就拆出来，没有就原样当正文 */
export function splitPaths(text) {
  const raw = text || '';
  const at = raw.lastIndexOf(PATHS_HEADER);
  if (at < 0 || (at > 0 && raw[at - 1] !== '\n')) return { body: raw, refs: [] };

  const lines = raw
    .slice(at + PATHS_HEADER.length)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const paths = lines.map((l) => (l.startsWith('- ') ? l.slice(2).trim() : ''));
  if (!paths.length || paths.some((p) => !p || !looksAbsolute(p))) return { body: raw, refs: [] };

  const refs = paths.map((p) => makeRef(p, /[\\/]$/.test(p) ? 'folder' : 'file'));
  return { body: raw.slice(0, at).trimEnd(), refs };
}

/** file:///Users/k/a%20b.txt -> /Users/k/a b.txt；不是 file 链接返回 null */
export function fromFileUri(uri) {
  try {
    const url = new URL(uri);
    if (url.protocol !== 'file:') return null;
    const p = decodeURIComponent(url.pathname);
    return /^\/[A-Za-z]:[\\/]/.test(p) ? p.slice(1) : p;
  } catch {
    return null;
  }
}

function cleanLine(line) {
  let p = line.trim();
  const quoted = /^(['"])(.*)\1$/.exec(p);
  if (quoted) p = quoted[2];
  if (/^file:\/\//i.test(p)) p = fromFileUri(p) ?? '';
  return p && p.length <= 1024 && looksAbsolute(p) ? p : '';
}

/**
 * 判断一段粘贴 / 拖入的文字是不是路径：每一行都得是绝对路径（或 ~/ 开头、file:// 链接），否则返回 null。
 * 只是“看起来像”——路径存不存在要再问服务端（见 api.statPaths），不存在的照普通文字处理。
 */
export function parsePathText(raw) {
  const lines = String(raw || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#')); // text/uri-list 里 # 开头的是注释
  if (!lines.length || lines.length > MAX_PATHS) return null;
  const paths = lines.map(cleanLine);
  return paths.every(Boolean) ? paths : null;
}
