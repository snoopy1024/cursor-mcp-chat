// 输入框里的「路径附件」：还没发出去的文件 / 文件夹路径，按对话各存一份（切换对话不会丢）。
// 路径从哪来：
//   - 粘贴：Cursor / Finder 里「复制路径」得到的绝对路径（addFromText）
//   - 拖入：从文件树拖进来时带的 file:// 链接（addFromDrop）
//   - 选择框：点 + → 选择文件 / 文件夹，由服务端弹出系统对话框（pick）
// 每一条都先问服务端核对过（存在、是文件还是文件夹）才会变成卡片，不存在的当普通文字处理。
import { api } from '../core/api.js';
import { MAX_PATHS, makeRef, parsePathText } from '../core/path-refs.js';
import { renderPathChips } from './path-chip.js';
import { toast } from './toast.js';

/**
 * @param root      卡片容器
 * @param onChange  列表变化后回调（输入框据此刷新发送按钮）
 */
export function createPathAttachments(root, onChange) {
  const byThread = new Map(); // threadId -> refs[]
  let current = null;
  let picking = false; // 系统选择框正开着

  const listOf = (id) => byThread.get(id) ?? [];

  function render() {
    renderPathChips(root, listOf(current), { onRemove: (ref) => set(current, listOf(current).filter((r) => r.path !== ref.path)) });
  }

  function set(id, refs) {
    if (refs.length) byThread.set(id, refs);
    else byThread.delete(id);
    if (id === current) render();
    onChange?.();
  }

  /** infos: 服务端核对过的 [{ path, kind }]；按路径去重，超过上限的丢掉并提示 */
  function add(threadId, infos) {
    const refs = listOf(threadId).slice();
    let dropped = 0;
    for (const info of infos) {
      if (refs.some((r) => r.path === info.path)) continue;
      if (refs.length >= MAX_PATHS) {
        dropped++;
        continue;
      }
      refs.push(makeRef(info.path, info.kind));
    }
    if (dropped) toast(`一条消息最多带 ${MAX_PATHS} 个路径，多出来的 ${dropped} 个没有添加`, 'error');
    set(threadId, refs);
  }

  /** 把一批路径文字核对一遍：全都存在才返回 [{ path, kind }]，否则返回 null（调用方当普通文字处理） */
  async function verify(paths) {
    try {
      const items = await api.statPaths(paths);
      return items.length === paths.length && items.every((i) => i.exists) ? items : null;
    } catch {
      return null; // 服务不可用 / 不是本机访问：照普通文字处理
    }
  }

  return {
    /** 切换到另一个对话：显示它自己的路径附件 */
    switchTo(threadId) {
      current = threadId;
      render();
    },
    list: () => listOf(current).slice(),
    count: () => listOf(current).length,
    /** 撤回回来的路径卡片：已经是核对过的，直接加到这个对话的路径附件里 */
    addRefs(threadId, refs) {
      if (refs.length) add(threadId, refs);
    },
    /** 发送或放进待发送区之后清空（默认清当前对话的；放进待发送区期间切走了对话时，要清原来那个） */
    clear(threadId = current) {
      set(threadId, []);
    },

    /**
     * 粘贴 / 拖入的文字如果全是存在的路径，变成卡片并返回 true；否则返回 false（调用方照常处理成文字）。
     * 调用方先用 parsePathText 同步判断“像不像路径”（决定要不要拦截默认粘贴），再用这个异步核对。
     */
    async addFromText(raw) {
      const paths = parsePathText(raw);
      if (!paths) return false;
      const threadId = current;
      const items = await verify(paths);
      if (!items) return false;
      add(threadId, items);
      return true;
    },

    /** 弹出系统选择框选文件 / 文件夹。框要 2~3 秒才出来，期间给个提示；框开着的时候不让重复点 */
    async pick(kind) {
      if (picking) return toast('选择框已经打开了，请在弹出的窗口里操作');
      picking = true;
      const threadId = current;
      toast('正在打开系统选择框…（要等 2~3 秒）', 'info', 3500);
      try {
        const { cancelled, items } = await api.pickPaths(kind);
        if (cancelled || !items.length) return;
        add(threadId, items);
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        picking = false;
      }
    },
  };
}
