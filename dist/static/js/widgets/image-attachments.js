// 图片附件：粘贴 / 拖拽 / 选择文件，大图自动压缩，带缩略图预览。
// 图片按对话各存一份（数据和规则见 core/image-drafts.js）：切换对话再切回来，没发出去的图片还在。
import { h } from '../core/utils.js';
import { MAX_IMAGES } from '../core/limits.js';
import { createImageDrafts } from '../core/image-drafts.js';
import { openLightbox } from './lightbox.js';
import { toast } from './toast.js';

const SKIP_COMPRESS_BYTES = 300 * 1024;
const MAX_DIM = 1600;
const QUALITY = 0.85;

function readAsDataURL(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

/** 超过 300KB 的图压到最长边 1600、JPEG 85%；压完反而更大就保留原图 */
async function compress(file) {
  const original = await readAsDataURL(file);
  if (file.size <= SKIP_COMPRESS_BYTES || file.type === 'image/gif') return { data: original, type: file.type, size: file.size };
  try {
    const img = await loadImage(original);
    const scale = Math.min(1, MAX_DIM / Math.max(img.width, img.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL('image/jpeg', QUALITY);
    const size = Math.round((data.length - data.indexOf(',') - 1) * 0.75);
    if (size < file.size) return { data, type: 'image/jpeg', size };
  } catch {
    // 压缩失败就用原图
  }
  return { data: original, type: file.type, size: file.size };
}

/**
 * @param previewRoot  缩略图容器
 * @param onChange     图片变了之后回调（输入框据此刷新发送按钮）
 */
export function createAttachments(previewRoot, onChange) {
  const drafts = createImageDrafts();
  let current = null; // 缩略图现在显示的是哪个对话的

  function render() {
    const threadId = current;
    previewRoot.replaceChildren(
      ...drafts.list(threadId).map((it) => {
        const img = h('img', { src: it.data, alt: it.name });
        img.addEventListener('click', () => openLightbox(it.data));
        const del = h('button', { type: 'button', title: '移除', text: '×' });
        del.addEventListener('click', () => {
          drafts.remove(threadId, it.id);
          render();
          onChange();
        });
        return h('div', { class: 'cp-prev' }, img, del);
      })
    );
    previewRoot.classList.toggle('hidden', !drafts.count(threadId));
  }

  return {
    /** 切换到另一个对话：显示它自己的图片，别的对话的图片留着，切回来还在 */
    switchTo(threadId) {
      current = threadId;
      render();
    },

    async addFiles(files) {
      const images = [...files].filter((f) => f.type.startsWith('image/'));
      if (!images.length) return false;
      // 读图 / 压缩是异步的，期间可能已经切到别的对话：图片要放进粘贴那一刻所在的对话，不能落到现在这个对话里
      const threadId = current;
      if (!threadId) return false; // 没有对话，图片没处放
      for (const f of images) {
        if (drafts.count(threadId) >= MAX_IMAGES) {
          toast(`最多添加 ${MAX_IMAGES} 张图片`, 'error');
          break;
        }
        try {
          const c = await compress(f);
          const { dropped } = drafts.add(threadId, [{ name: f.name || `image-${Date.now()}.png`, ...c }]);
          if (dropped) {
            toast(`最多添加 ${MAX_IMAGES} 张图片`, 'error'); // 压缩期间又加了别的图，这张放不下了
            break;
          }
        } catch {
          toast(`读取图片失败：${f.name}`, 'error');
        }
      }
      if (threadId === current) render();
      onChange();
      return true;
    },
    /** 已经读好的图片（撤回回来的）直接放进这个对话：[{ name, data, type, size }]；调用方先保证放得下 */
    addData(threadId, list) {
      drafts.add(threadId, list);
      if (threadId === current) render();
      onChange();
    },
    /** 现在这个对话的图片（发送用）：[{ name, data, type, size }] */
    list: () => drafts.list(current).map(({ name, data, type, size }) => ({ name, data, type, size })),
    count: () => drafts.count(current),
    /** 清空（发送或放进排队区之后）。默认清现在这个对话的；放进排队区期间切走了对话时，要清原来那个 */
    clear(threadId = current) {
      drafts.clear(threadId);
      if (threadId === current) render();
      onChange();
    },
    /** 对话被删了，它没发出去的图片也一起清掉 */
    prune: (validIds) => drafts.prune(validIds),
  };
}
