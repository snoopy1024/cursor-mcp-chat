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
export declare function readImageHeader(buf: Buffer): ImageHeader | undefined;
