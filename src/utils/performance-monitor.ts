/**
 * MCP Feedback Collector - 性能监控工具
 */

/**
 * 性能指标接口
 */
export interface PerformanceMetrics {
  // 内存使用
  memoryUsage: {
    heapUsed: number;
    heapTotal: number;
    external: number;
    rss: number;
  };
  
  // CPU使用
  cpuUsage: {
    user: number;
    system: number;
  };
  
  // 运行时间
  uptime: number;
  
  // 请求统计
  requestStats: {
    total: number;
    successful: number;
    failed: number;
    averageResponseTime: number;
  };
  
  // WebSocket连接
  websocketStats: {
    activeConnections: number;
    totalConnections: number;
  };
  
  // 会话统计
  sessionStats: {
    totalSessions: number;
  };
}

/**
 * 性能监控器类
 */
export class PerformanceMonitor {
  private startTime: number;
  private requestStats = {
    total: 0,
    successful: 0,
    failed: 0,
    responseTimes: [] as number[]
  };
  
  private websocketStats = {
    activeConnections: 0,
    totalConnections: 0
  };
  
  private sessionStats = {
    totalSessions: 0
  };

  constructor() {
    this.startTime = Date.now();
  }

  /**
   * 记录HTTP请求
   */
  recordRequest(responseTime: number, success: boolean): void {
    this.requestStats.total++;
    this.requestStats.responseTimes.push(responseTime);
    
    if (success) {
      this.requestStats.successful++;
    } else {
      this.requestStats.failed++;
    }
    
    // 保持最近1000个响应时间记录
    if (this.requestStats.responseTimes.length > 1000) {
      this.requestStats.responseTimes = this.requestStats.responseTimes.slice(-1000);
    }
  }

  /**
   * 记录WebSocket连接
   */
  recordWebSocketConnection(): void {
    this.websocketStats.activeConnections++;
    this.websocketStats.totalConnections++;
  }

  /**
   * 记录WebSocket断开连接
   */
  recordWebSocketDisconnection(): void {
    this.websocketStats.activeConnections = Math.max(0, this.websocketStats.activeConnections - 1);
  }

  /**
   * 记录会话创建
   */
  recordSessionCreated(): void {
    this.sessionStats.totalSessions++;
  }

  /**
   * 获取当前性能指标
   */
  getMetrics(): PerformanceMetrics {
    const memoryUsage = process.memoryUsage();
    const cpuUsage = process.cpuUsage();
    
    return {
      memoryUsage: {
        heapUsed: memoryUsage.heapUsed,
        heapTotal: memoryUsage.heapTotal,
        external: memoryUsage.external,
        rss: memoryUsage.rss
      },
      cpuUsage: {
        user: cpuUsage.user,
        system: cpuUsage.system
      },
      uptime: Date.now() - this.startTime,
      requestStats: {
        total: this.requestStats.total,
        successful: this.requestStats.successful,
        failed: this.requestStats.failed,
        averageResponseTime: this.calculateAverageResponseTime()
      },
      websocketStats: { ...this.websocketStats },
      sessionStats: { ...this.sessionStats }
    };
  }

  /**
   * 计算平均响应时间
   */
  private calculateAverageResponseTime(): number {
    if (this.requestStats.responseTimes.length === 0) {
      return 0;
    }
    
    const sum = this.requestStats.responseTimes.reduce((a, b) => a + b, 0);
    return sum / this.requestStats.responseTimes.length;
  }

  /**
   * 获取格式化的性能报告
   */
  getFormattedReport(): string {
    const metrics = this.getMetrics();
    
    return `
📊 性能监控报告
================

💾 内存使用:
  - 堆内存使用: ${(metrics.memoryUsage.heapUsed / 1024 / 1024).toFixed(2)} MB
  - 堆内存总量: ${(metrics.memoryUsage.heapTotal / 1024 / 1024).toFixed(2)} MB
  - 外部内存: ${(metrics.memoryUsage.external / 1024 / 1024).toFixed(2)} MB
  - RSS: ${(metrics.memoryUsage.rss / 1024 / 1024).toFixed(2)} MB

⏱️ 运行时间: ${(metrics.uptime / 1000).toFixed(2)} 秒

🌐 HTTP请求统计:
  - 总请求数: ${metrics.requestStats.total}
  - 成功请求: ${metrics.requestStats.successful}
  - 失败请求: ${metrics.requestStats.failed}
  - 平均响应时间: ${metrics.requestStats.averageResponseTime.toFixed(2)} ms

🔌 WebSocket统计:
  - 活跃连接: ${metrics.websocketStats.activeConnections}
  - 总连接数: ${metrics.websocketStats.totalConnections}

📋 会话统计:
  - 总会话数: ${metrics.sessionStats.totalSessions}
`;
  }
}

// 全局性能监控实例
export const performanceMonitor = new PerformanceMonitor();
