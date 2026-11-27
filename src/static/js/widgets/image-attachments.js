// 图片附件：粘贴 / 拖拽 / 选择文件，大图自动压缩，带缩略图预览
import { h } from '../core/utils.js';
import { MAX_IMAGES } from '../core/limits.js';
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

export function createAttachments(previewRoot, onChange) {
  let items = []; // { id, name, data, type, size }

  function render() {
    previewRoot.replaceChildren(
      ...items.map((it) => {
        const img = h('img', { src: it.data, alt: it.name });
        img.addEventListener('click', () => openLightbox(it.data));
        const del = h('button', { type: 'button', title: '移除', text: '×' });
        del.addEventListener('click', () => {
          items = items.filter((x) => x.id !== it.id);
          render();
          onChange();
        });
        return h('div', { class: 'cp-prev' }, img, del);
      })
    );
    previewRoot.classList.toggle('hidden', !items.length);
  }

  return {
    async addFiles(files) {
      const images = [...files].filter((f) => f.type.startsWith('image/'));
      if (!images.length) return false;
      for (const f of images) {
        if (items.length >= MAX_IMAGES) {
          toast(`最多添加 ${MAX_IMAGES} 张图片`, 'error');
          break;
        }
        try {
          const c = await compress(f);
          items.push({ id: crypto.randomUUID(), name: f.name || `image-${Date.now()}.png`, ...c });
        } catch {
          toast(`读取图片失败：${f.name}`, 'error');
        }
      }
      render();
      onChange();
      return true;
    },
    /** 已经读好的图片（撤回回来的）直接放进来：[{ name, data, type, size }]；调用方先保证放得下 */
    addData(list) {
      for (const it of list) {
        if (items.length >= MAX_IMAGES) break;
        items.push({ id: crypto.randomUUID(), name: it.name, data: it.data, type: it.type, size: it.size });
      }
      render();
      onChange();
    },
    list: () => items.map(({ name, data, type, size }) => ({ name, data, type, size })),
    count: () => items.length,
    clear() {
      items = [];
      render();
      onChange();
    },
  };
}
