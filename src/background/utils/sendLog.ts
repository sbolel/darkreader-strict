declare const __DEBUG__: boolean;
declare const __LOG__: 'info' | 'warn' | 'assert';
declare const __LOG_PORT__: number;

let socket: WebSocket | null = null;
let messageQueue: string[] = [];
function createSocket(): void {
    if (socket) {
        return;
    }
    const newSocket = new WebSocket(`ws://localhost:${__LOG_PORT__}`);
    socket = newSocket;
    newSocket.addEventListener('open', () => {
        messageQueue.forEach((message) => newSocket.send(message));
        messageQueue = [];
    });
}

export function sendLog(level: 'info' | 'warn' | 'assert', ...args: any[]): void {
    if (!__DEBUG__ || !__LOG__) {
        return;
    }
    const message = JSON.stringify({level, log: args});
    if (socket && socket.readyState === socket.OPEN) {
        socket.send(message);
    } else {
        createSocket();
        messageQueue.push(message);
    }
}
