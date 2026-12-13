// Language Server transport layer: JSON-RPC 2.0 framing over stdio.
//
// The server is transport-agnostic: `LspConnection` reads `Content-Length`
// framed messages from stdin and writes framed responses to stdout. The LSP
// logic itself lives in `server.ts` and operates on the `Connection` API.

import type { Readable, Writable } from "node:stream";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export type IncomingMessage = JsonRpcRequest | JsonRpcNotification;

export interface Connection {
  send(msg: JsonRpcResponse | JsonRpcNotification): void;
  onMessage(handler: (msg: IncomingMessage) => void): void;
  onClose(handler: () => void): void;
  /** Start consuming the input stream. */
  listen(): void;
}

export class StdioConnection implements Connection {
  private buffer = Buffer.alloc(0);
  private handler: ((msg: IncomingMessage) => void) | null = null;
  private closeHandler: (() => void) | null = null;
  private closed = false;

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
  ) {}

  onMessage(handler: (msg: IncomingMessage) => void): void {
    this.handler = handler;
  }

  onClose(handler: () => void): void {
    this.closeHandler = handler;
  }

  listen(): void {
    this.input.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      this.buffer = Buffer.concat([this.buffer, buf]);
      this.drain();
    });
    this.input.on("end", () => {
      if (!this.closed) {
        this.closed = true;
        this.closeHandler?.();
      }
    });
    // Клиент закрыл поток (EPIPE) — это нормальный конец сессии.
    this.input.on("error", () => {
      this.closed = true;
      this.closeHandler?.();
    });
    this.output.on("error", () => {
      this.closed = true;
    });
  }

  private drain(): void {
    for (;;) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const header = this.buffer.slice(0, headerEnd).toString("ascii");
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) {
        // Malformed header: drop it to avoid stalling.
        this.buffer = this.buffer.slice(headerEnd + 4);
        continue;
      }
      const length = Number(match[1]);
      const bodyStart = headerEnd + 4;
      if (this.buffer.length < bodyStart + length) return;
      const body = this.buffer.slice(bodyStart, bodyStart + length).toString("utf8");
      this.buffer = this.buffer.slice(bodyStart + length);
      let msg: IncomingMessage;
      try {
        msg = JSON.parse(body) as IncomingMessage;
      } catch {
        continue;
      }
      this.handler?.(msg);
    }
  }

  send(msg: JsonRpcResponse | JsonRpcNotification): void {
    if (this.closed) return;
    const body = JSON.stringify(msg);
    const payload = `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`;
    try {
      this.output.write(payload);
    } catch {
      this.closed = true;
    }
  }
}

/** Транспорт LSP поверх TCP-сокета (для `tsl serve`). */
export class TcpConnection implements Connection {
  private buffer = Buffer.alloc(0);
  private handler: ((msg: IncomingMessage) => void) | null = null;
  private closeHandler: (() => void) | null = null;

  constructor(private readonly socket: import("node:net").Socket) {}

  onMessage(handler: (msg: IncomingMessage) => void): void {
    this.handler = handler;
  }

  onClose(handler: () => void): void {
    this.closeHandler = handler;
  }

  listen(): void {
    this.socket.on("data", (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      for (;;) {
        const head = this.buffer.indexOf("\r\n\r\n");
        if (head < 0) return;
        const m = /Content-Length:\s*(\d+)/i.exec(this.buffer.slice(0, head).toString("ascii"));
        if (!m) {
          this.buffer = this.buffer.slice(head + 4);
          continue;
        }
        const len = Number(m[1]);
        if (this.buffer.length < head + 4 + len) return;
        const body = this.buffer.slice(head + 4, head + 4 + len).toString("utf8");
        this.buffer = this.buffer.slice(head + 4 + len);
        try {
          this.handler?.(JSON.parse(body) as IncomingMessage);
        } catch {
          /* не JSON — пропускаем */
        }
      }
    });
    this.socket.on("close", () => this.closeHandler?.());
  }

  send(msg: JsonRpcResponse | JsonRpcNotification): void {
    const body = JSON.stringify(msg);
    this.socket.write(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`);
  }
}

/** Frame a message exactly as LSP expects (also used by tests). */
export function frameMessage(msg: JsonRpcResponse | JsonRpcNotification): string {
  const body = JSON.stringify(msg);
  return `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`;
}
