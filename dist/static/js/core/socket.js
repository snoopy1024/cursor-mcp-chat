// Socket.IO 连接：无限重连（旧页面只重连 5 次，是“莫名被断开”的常见原因）
export function connectSocket(handlers) {
  const socket = window.io({
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 500,
    reconnectionDelayMax: 5000,
  });

  socket.on('connect', () => handlers.onConnect?.());
  socket.on('disconnect', () => handlers.onDisconnect?.());
  socket.on('hub:thread', (p) => handlers.onThread?.(p));
  socket.on('hub:message', (p) => handlers.onMessage?.(p));
  socket.on('hub:message_update', (p) => handlers.onMessageUpdate?.(p));
  socket.on('hub:thread_removed', (p) => handlers.onThreadRemoved?.(p));
  socket.on('feedback_submitted', (p) => handlers.onSubmitted?.(p));
  socket.on('feedback_error', (p) => handlers.onSubmitError?.(p));

  return {
    sendReply: (payload) => socket.emit('submit_feedback', payload),
    // 只在连着时上报：断线期间 emit 会被缓冲，重连后会一次性冲出一串过期的活动
    reportActivity: () => {
      if (socket.connected) socket.emit('user_activity');
    },
  };
}
