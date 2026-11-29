// Socket.IO 连接：无限重连（旧页面只重连 5 次，是“莫名被断开”的常见原因）
const CLIENT_SCRIPT = '/socket.io/socket.io.js';
const RELOAD_SCRIPT_MS = 3000;

function attach(handlers) {
  const socket = window.io({
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 500,
    reconnectionDelayMax: 5000,
  });

  socket.on('connect', () => handlers.onConnect?.());
  socket.on('disconnect', () => handlers.onDisconnect?.());
  socket.on('connect_error', () => handlers.onConnectError?.()); // 第一次就连不上：disconnect 不会触发，靠它知道
  socket.on('hub:thread', (p) => handlers.onThread?.(p));
  socket.on('hub:message', (p) => handlers.onMessage?.(p));
  socket.on('hub:message_update', (p) => handlers.onMessageUpdate?.(p));
  socket.on('hub:thread_removed', (p) => handlers.onThreadRemoved?.(p));
  socket.on('feedback_submitted', (p) => handlers.onSubmitted?.(p));
  socket.on('feedback_error', (p) => handlers.onSubmitError?.(p));

  return {
    // 返回是否真的发出去了。没连上就别发：socket.io 会把消息缓存到重连后才发出，
    // 用户早就当它失败了，结果又悄悄送出一份。
    sendReply: (payload) => {
      if (!socket.connected) return false;
      socket.emit('submit_feedback', payload);
      return true;
    },
  };
}

export function connectSocket(handlers) {
  if (typeof window.io === 'function') return attach(handlers);

  // 服务不在线时打开的离线页面：socket.io 的客户端脚本没加载到。先当作“断线”显示本机缓存，
  // 每隔几秒试着把脚本补载进来，服务一回来就连上
  let real = null;
  let loading = false;
  handlers.onConnectError?.();
  const timer = setInterval(() => {
    if (loading) return;
    loading = true;
    const script = document.createElement('script');
    script.src = CLIENT_SCRIPT;
    script.onload = () => {
      clearInterval(timer);
      real = attach(handlers);
    };
    script.onerror = () => {
      loading = false;
      script.remove();
    };
    document.head.append(script);
  }, RELOAD_SCRIPT_MS);

  return { sendReply: (payload) => real?.sendReply(payload) ?? false };
}
