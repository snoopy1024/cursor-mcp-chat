// 输入框里「还没发出去的图片」：按对话各存一份，切换对话再切回来还在（和文字草稿、路径卡片一样）。
// 只放在内存里：图片是 base64，体积大，不进 localStorage；刷新页面后没发出去的图片就没了（想留着请放进排队区）。
// 这个文件只有数据和规则，没有 DOM，可以直接单测；缩略图和压缩见 widgets/image-attachments.js。
import { MAX_IMAGES } from './limits.js';

/**
 * 每张图：{ id, name, data（base64 data URL）, type, size }。
 * @param opts.max    每个对话最多放几张（默认 MAX_IMAGES）
 * @param opts.newId  生成图片 id（测试里换成可预测的）
 */
export function createImageDrafts({ max = MAX_IMAGES, newId = () => crypto.randomUUID() } = {}) {
  const byThread = new Map(); // threadId -> 图片数组
  const listOf = (threadId) => byThread.get(threadId) ?? [];

  return {
    /** 这个对话现在放着的图片（返回副本，外面怎么改数组都不影响这里） */
    list: (threadId) => listOf(threadId).slice(),
    count: (threadId) => listOf(threadId).length,

    /**
     * 往这个对话加图片，放不下（超过上限）的丢掉。返回 { added, dropped }。
     * 没有对话（threadId 为空）什么都不加：图片得有个归属，切换对话时才知道谁带着它。
     */
    add(threadId, images) {
      if (!threadId) return { added: 0, dropped: images.length };
      const room = Math.max(0, max - listOf(threadId).length);
      const taken = images.slice(0, room).map(({ name, data, type, size }) => ({ id: newId(), name, data, type, size }));
      if (taken.length) byThread.set(threadId, [...listOf(threadId), ...taken]);
      return { added: taken.length, dropped: images.length - taken.length };
    },

    remove(threadId, id) {
      const rest = listOf(threadId).filter((img) => img.id !== id);
      if (rest.length) byThread.set(threadId, rest);
      else byThread.delete(threadId);
    },

    /** 清空这个对话的图片（发出去 / 放进排队区之后）；别的对话的不动 */
    clear: (threadId) => void byThread.delete(threadId),

    /** 只留下 validIds 里还存在的对话：对话被删了，它没发出去的图片也一起清掉（base64 很占内存） */
    prune(validIds) {
      const valid = new Set(validIds);
      for (const id of [...byThread.keys()]) if (!valid.has(id)) byThread.delete(id);
    },
  };
}
