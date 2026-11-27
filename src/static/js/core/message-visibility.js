// 聊天里不显示的消息：
//   - 撤回的指令：撤回就是“没发过”，气泡直接消失，内容回到输入框
//   - 老版本在 AI 取走排队指令时插的“AI 已取走 N 条排队指令”系统提示：现在改成气泡上的“排队中…”消失，这条提示多余；
//     老对话的记录里还留着，渲染时一并隐藏
const LEGACY_TAKEN_NOTICE = /^AI 已取走 \d+ 条排队指令$/;

export function isHiddenMessage(m) {
  if (m.withdrawn) return true;
  return m.role === 'system' && LEGACY_TAKEN_NOTICE.test((m.text || '').trim());
}
