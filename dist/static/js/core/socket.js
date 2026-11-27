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
  socket.on('hub:deadline', (p) => handlers.onDeadline?.(p));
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
    // 只在连着时上报：断线期间 emit 会被缓冲，重连后会一次性冲出一串过期的活动。
    // threadId 是用户正在看的对话：这次操作只算给它（延后它的「无人响应就结束」时刻）。
    reportActivity: (threadId) => {
      if (socket.connected) socket.emit('user_activity', threadId ? { threadId } : undefined);
    },
  };
}
