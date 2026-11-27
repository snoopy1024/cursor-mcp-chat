// 排队区的卡片合并成一条回复：AI 汇报时，排队区里所有卡片作为同一次回复发出（一次汇报只能回复一次）。
//   - 只有一张卡片：原样发出
//   - 多张卡片：按顺序编号（1. 2. 3.），文字里的“附带路径”段合并、去重后放在最后
//   - 图片总数不能超过上限、文字不能超过上限：放不下的卡片原样留在排队区，等下一次汇报
// 只有纯函数，没有 DOM，可以直接单测。
import { MAX_IMAGES } from './limits.js';
import { MAX_MESSAGE_CHARS, joinPaths, splitPaths } from './path-refs.js';

/** 一张卡片没有正文时，编号后面写什么，免得出现空的“2.” */
function bodyOf(card, body, refs) {
  if (body) return body;
  if (card.images.length) return '（见图片）';
  return refs.length ? '（见下方路径）' : '';
}

function render(cards) {
  if (!cards.length) return { text: '', images: [] };
  if (cards.length === 1) return { text: cards[0].text, images: cards[0].images.slice() };

  const seen = new Set();
  const refs = [];
  const lines = cards.map((card, i) => {
    const parts = splitPaths(card.text);
    for (const ref of parts.refs) {
      if (seen.has(ref.path)) continue;
      seen.add(ref.path);
      refs.push(ref);
    }
    return `${i + 1}. ${bodyOf(card, parts.body, parts.refs)}`;
  });
  return { text: joinPaths(lines.join('\n\n'), refs), images: cards.flatMap((c) => c.images) };
}

/**
 * 现在能自动发出的卡片：遇到第一张“正忙”的卡片（正在编辑 / 正在被 ↑ 发出）就停，
 * 它和排在它后面的都原样留着，顺序不乱。否则自动发送会把正在改的卡片按旧文字发走，打到一半的字也跟着丢。
 */
export function takeable(items, isLocked) {
  const cut = items.findIndex((item) => isLocked(item.id));
  return cut < 0 ? items : items.slice(0, cut);
}

/**
 * items：排队区的卡片 [{ id, text, images: [...] }]（按排队顺序）
 * 返回 { text, images, taken }：taken 是这次合并进去的卡片，没放进去的不在里面，调用方保留它们。
 * 第一张卡片无论如何都会带上（一张卡片本身已经受上限约束）；从第二张起放不下就停，保持顺序、不跳着取。
 */
export function mergeStaged(items, { maxImages = MAX_IMAGES, maxChars = MAX_MESSAGE_CHARS } = {}) {
  const taken = [];
  let imageCount = 0;
  for (const item of items) {
    if (taken.length) {
      if (imageCount + item.images.length > maxImages) break;
      if (render([...taken, item]).text.length > maxChars) break;
    }
    taken.push(item);
    imageCount += item.images.length;
  }
  return { ...render(taken), taken };
}
