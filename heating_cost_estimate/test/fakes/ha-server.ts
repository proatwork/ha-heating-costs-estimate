/** An in-memory Home Assistant WebSocket server that speaks the auth and id protocol. */
import type { WebSocketLike } from '../../src/io/ha.js';

type Message = Record<string, any>;
type Listener = (event: { data?: unknown }) => void;

export class FakeSocket implements WebSocketLike {
  private readonly listeners = new Map<string, Listener[]>();
  closed = false;

  constructor(private readonly server: FakeHaServer) {
    this.push({ type: 'auth_required', ha_version: '2026.12.0' });
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  send(data: string): void {
    if (this.closed) throw new Error('socket closed');
    this.server.receive(this, JSON.parse(data) as Message);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    setTimeout(() => this.emit('close', {}), 0);
  }

  push(message: Message): void {
    setTimeout(() => {
      if (!this.closed) this.emit('message', { data: JSON.stringify(message) });
    }, 0);
  }

  private emit(type: string, event: { data?: unknown }): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

export class FakeHaServer {
  readonly token = 'supervisor-token';
  readonly sockets: FakeSocket[] = [];
  /** Every command received after auth, newest last. */
  readonly commands: Message[] = [];
  readonly handlers: Record<string, (message: Message) => unknown> = {};
  /** Event types whose subscription HA answers with an error. */
  readonly failingSubscriptions = new Set<string>();
  private readonly subscriptions: { socket: FakeSocket; id: number; eventType: string }[] = [];

  readonly createSocket = (): WebSocketLike => {
    const socket = new FakeSocket(this);
    this.sockets.push(socket);
    return socket;
  };

  receive(socket: FakeSocket, message: Message): void {
    if (message.type === 'auth') {
      socket.push(
        message.access_token === this.token
          ? { type: 'auth_ok' }
          : { type: 'auth_invalid', message: 'Invalid access token' },
      );
      return;
    }
    this.commands.push(message);
    if (message.type === 'subscribe_events') {
      if (this.failingSubscriptions.has(message.event_type)) {
        socket.push({ id: message.id, type: 'result', success: false, error: { code: 'nope' } });
        return;
      }
      this.subscriptions.push({ socket, id: message.id, eventType: message.event_type });
      socket.push({ id: message.id, type: 'result', success: true, result: null });
      return;
    }
    const handler = this.handlers[message.type];
    if (!handler) {
      socket.push({
        id: message.id,
        type: 'result',
        success: false,
        error: { code: 'unknown_command' },
      });
      return;
    }
    socket.push({ id: message.id, type: 'result', success: true, result: handler(message) });
  }

  /** Closes the current connection, as an HA restart does. */
  restart(): void {
    this.sockets.at(-1)?.close();
  }

  fireEvent(eventType: string, data: Message = {}): void {
    for (const sub of this.subscriptions) {
      if (sub.eventType === eventType && !sub.socket.closed) {
        sub.socket.push({ id: sub.id, type: 'event', event: { event_type: eventType, data } });
      }
    }
  }

  commandsOfType(type: string): Message[] {
    return this.commands.filter((command) => command.type === type);
  }
}

/** Resolves once the condition holds, polling the event loop. */
export async function waitFor(condition: () => boolean, timeoutMs = 1000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}
