/**
 * cursor-mcp-chat - 端口检查
 *
 * 聊天页端口是固定的（默认 18053），只检查、不抢占：
 * 不会换端口，也不会去结束占着端口的进程（那可能是别的程序，或者别的窗口里正在干活的后台）。
 */
export declare class PortManager {
    private readonly bindHost;
    /** @param bindHost 服务实际要监听的地址（默认只听本机），探测端口时也用同一个地址 */
    constructor(bindHost?: string);
    /** 端口是不是空的 */
    isPortAvailable(port: number): Promise<boolean>;
    /** 试着在 host（不传 = 所有地址）上监听一下这个端口，监听得上就是空的 */
    private probe;
    /** 谁占着这个端口（给报错信息用）：查不到就说不知道 */
    describeOccupant(port: number): Promise<string>;
}
