import { store } from './core/state.js';
import { createController } from './core/controller.js';
import { mountThreadList } from './widgets/thread-list.js';
import { mountChatHeader } from './widgets/chat-header.js';
import { mountMessageList } from './widgets/message-list.js';
import { mountComposer } from './widgets/composer.js';
import { mountLightbox } from './widgets/lightbox.js';
import { initNotify } from './widgets/notify.js';
import { initActivityPing } from './widgets/activity.js';

const $ = (id) => document.getElementById(id);

const ctx = createController();

mountLightbox($('lightbox'));
mountThreadList($('sidebar'), ctx);
mountChatHeader($('chat-header'));
mountMessageList($('message-list'));
mountComposer($('composer'), ctx);
initNotify();
initActivityPing(() => ctx.reportActivity());

// 移动端侧栏开合
store.on('sidebarOpen', (open) => $('app').classList.toggle('sidebar-open', open));
$('sidebar-backdrop').addEventListener('click', () => store.set({ sidebarOpen: false }));

ctx.init();
