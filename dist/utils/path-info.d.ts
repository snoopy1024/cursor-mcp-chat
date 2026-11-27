/**
 * 本地路径信息：聊天页把「文件 / 文件夹路径」当附件发给 AI 时，先问服务端这条路径存不存在、是文件还是文件夹。
 *
 * 浏览器拿不到本地文件的真实路径，所以路径只能来自：粘贴（Cursor 里「复制路径」）、拖入时带的 file:// 链接、
 * 或者服务端弹出的系统选择框（见 native-picker.ts）。这里负责把它们统一成绝对路径并核对。
 */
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
export declare const MAX_STAT_PATHS = 50;
/**
 * 把用户贴来的一段路径文字整理成绝对路径：去引号、file:// 链接、~ 展开、去掉结尾斜杠。
 * 不是绝对路径（相对路径、普通句子）返回 null。
 */
export declare function normalizeInputPath(raw: string, home?: string): string | null;
export declare function statPath(raw: string, home?: string): PathInfo;
/** 批量核对（超过 MAX_STAT_PATHS 的部分直接丢掉） */
export declare function statPaths(raws: readonly unknown[], home?: string): PathInfo[];
//# sourceMappingURL=path-info.d.ts.map