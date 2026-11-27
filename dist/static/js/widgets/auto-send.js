// 排队区自动发出：AI 汇报、对话变成“等你回复”时，这个对话排队区里的卡片合并成一条，作为这次的回复发给 Cursor。
//
// - 只在“刚变成等你回复”的那一刻触发（页面刚打开时已经在等你回复也算）；
//   卡片是汇报弹出之后才加进来的（比如刚撤回一条放回来编辑），不会被立刻发走。
// - 多个标签页同时开着时只有一个会真正发：用 Web Locks 串行地“重新读一遍 → 拿走卡片”，后到的看见空了就不发；
//   另一个标签页拿走卡片后，这边通过 storage 事件同步（见 core/staged.js）。
// - 发出的时候卡片已经从排队区拿走；发不出去（断线 / AI 已走）时由 deliver 的失败回调把卡片放回排队区，不丢。
// - 连接还没建好、或者上一条回复还在发送时先等着，等条件满足（flush）再发。
// - 正在编辑 / 正被 ↑ 发出的卡片不碰，也不越过它去发后面的（顺序不乱）；它们留在排队区，改完 / 发完再说。
import { store } from '../core/state.js';
import { staged } from '../core/staged.js';
import { mergeStaged, takeable } from '../core/staged-merge.js';
import { composerMode } from '../core/thread-state.js';
import { urlToImageData } from '../core/image-data.js';
import { toast } from './toast.js';

/** 重新读一遍排队区，把能合并的卡片拿走（正忙的卡片和它后面的不动）；没有卡片返回 null */
function takeNow(threadId, isLocked) {
  staged.reload();
  const batch = mergeStaged(takeable(staged.list(threadId), isLocked));
  if (!batch.taken.length) return null;
  staged.removeMany(threadId, batch.taken.map((it) => it.id));
  return batch;
}

const take = (threadId, isLocked) =>
  navigator.locks ? navigator.locks.request('cf-auto-send', () => takeNow(threadId, isLocked)) : Promise.resolve(takeNow(threadId, isLocked));

/**
 * @param opts.isBusy()  上一条回复是否还在发送
 * @param opts.isLocked(cardId)  这张卡片是否正忙（正在编辑 / 正被 ↑ 发出）：自动发送不碰它，也不越过它
 * @param opts.deliver({ threadId, text, images, restore })  把这条合并后的回复发出去（images 是带 base64 的图片）；
 *                       发不出去时调用 restore() 把卡片放回排队区
 * @returns { flush, dueNow }  flush：条件可能满足了（上一条发完了）就调一下；dueNow(threadId)：见下面
 */
export function mountAutoSend({ isBusy, isLocked = () => false, deliver }) {
  const wasReply = new Map(); // threadId -> 上一次看到时是不是“等你回复”
  const due = new Set(); // 该自动发出、还没处理的对话
  let running = false;

  async function runOne(thread) {
    const batch = await take(thread.id, isLocked);
    if (!batch) return;
    const restore = () => staged.restore(thread.id, batch.taken);
    let images;
    try {
      images = await Promise.all(batch.images.map(urlToImageData));
    } catch (e) {
      restore();
      toast(`排队的指令没发出去，已放回排队区：${e.message}`, 'error', 5200);
      return;
    }
    deliver({ threadId: thread.id, text: batch.text, images, restore });
  }

  async function flush() {
    if (running) return;
    running = true;
    try {
      while (due.size && !isBusy() && store.get('connected')) {
        const id = due.values().next().value;
        due.delete(id);
        const thread = store.get('threads').find((t) => t.id === id);
        if (!thread || composerMode(thread) !== 'reply' || !staged.list(id).length) continue;
        await runOne(thread);
      }
    } finally {
      running = false;
    }
  }

  store.on('threads', (threads) => {
    for (const t of threads) {
      const reply = composerMode(t) === 'reply';
      if (reply && !wasReply.get(t.id) && staged.list(t.id).length) due.add(t.id);
      wasReply.set(t.id, reply);
    }
    flush();
  });
  store.on('connected', flush);

  /**
   * 卡片是汇报弹出之后才进排队区的（比如图片还没传完，AI 就汇报了）：不会再有“刚变成等你回复”的那一刻，
   * 调用方在卡片进来之后调一下，让它现在就发出去。对话不在等你回复就什么都不做。
   */
  function dueNow(threadId) {
    const thread = store.get('threads').find((t) => t.id === threadId);
    if (!thread || composerMode(thread) !== 'reply') return;
    due.add(threadId);
    flush();
  }

  return { flush, dueNow };
}
