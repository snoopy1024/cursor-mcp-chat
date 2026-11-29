/**
 * 只读图片文件头，不解码像素：拿到格式 / 宽 / 高，顺便确认文件没被截断。
 *
 * 为什么要有它：Jimp 是纯 JS 解码，一张 2880×1800 的截图要解码一次就是几百毫秒、几十 MB 内存，
 * 还会把事件循环卡住。只是想知道“多大、有没有损坏”的话，读几十个字节就够了。
 * 认不出来（格式不支持、结构不对、疑似截断）一律返回 undefined，调用方再退回完整解码去判断。
 */

export interface ImageHeader {
  format: 'png' | 'jpeg' | 'gif';
  width: number;
  height: number;
  /** 带透明通道（只有 PNG 的 灰度+透明 / 真彩+透明 算，tRNS 透明色不算） */
  hasAlpha: boolean;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IEND = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44]); // 长度 0 + "IEND"

function readPng(buf: Buffer): ImageHeader | undefined {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return undefined;
  if (buf.toString('latin1', 12, 16) !== 'IHDR') return undefined;
  // 末尾必须是 IEND 块（长度 0 + "IEND" + 4 字节 CRC），否则多半是传了一半
  if (!buf.subarray(buf.length - 12, buf.length - 4).equals(PNG_IEND)) return undefined;
  const colorType = buf[25];
  return { format: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), hasAlpha: colorType === 4 || colorType === 6 };
}

/** JPEG：SOF0~SOF15（C4/C8/CC 不是帧头）里存着高和宽 */
function isStartOfFrame(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function readJpeg(buf: Buffer): ImageHeader | undefined {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return undefined;
  // 末尾必须是 EOI（FF D9），允许尾部有补零
  let end = buf.length;
  while (end > 2 && buf[end - 1] === 0x00) end--;
  if (buf[end - 2] !== 0xff || buf[end - 1] !== 0xd9) return undefined;

  let pos = 2;
  while (pos + 4 <= buf.length) {
    if (buf[pos] !== 0xff) return undefined;
    const marker = buf[pos + 1]!;
    if (marker === 0xff) { pos++; continue; } // 填充字节
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { pos += 2; continue; } // 没有长度的标记
    if (marker === 0xd9 || marker === 0xda) return undefined; // 还没见到帧头就到了数据区
    const length = buf.readUInt16BE(pos + 2);
    if (length < 2) return undefined;
    if (isStartOfFrame(marker)) {
      if (pos + 9 > buf.length) return undefined;
      return { format: 'jpeg', height: buf.readUInt16BE(pos + 5), width: buf.readUInt16BE(pos + 7), hasAlpha: false };
    }
    pos += 2 + length;
  }
  return undefined;
}

function readGif(buf: Buffer): ImageHeader | undefined {
  if (buf.length < 14) return undefined;
  const magic = buf.toString('latin1', 0, 6);
  if (magic !== 'GIF87a' && magic !== 'GIF89a') return undefined;
  if (buf[buf.length - 1] !== 0x3b) return undefined; // 结尾标记
  return { format: 'gif', width: buf.readUInt16LE(6), height: buf.readUInt16LE(8), hasAlpha: false };
}

export function readImageHeader(buf: Buffer): ImageHeader | undefined {
  try {
    const header = readPng(buf) ?? readJpeg(buf) ?? readGif(buf);
    return header && header.width > 0 && header.height > 0 ? header : undefined;
  } catch {
    return undefined;
  }
}
