/**
 * JSON-RPC 2.0 over a pair of line streams: the wire between the extension host
 * and an extension's child process.
 *
 * Both ends are a Peer. Each side can ask the other (request), tell it
 * (notify) and answer it (handler). One JSON object per line, so a stray
 * partial write never desynchronises the stream. Every pending request fails
 * when the peer closes, which is what lets the host notice a crash mid call.
 */

class RpcError extends Error {
  constructor(message, code = -32000, data) {
    super(message);
    this.name = "RpcError";
    this.rpcCode = code;
    if (data && data.code) this.code = data.code;
  }
}

class Peer {
  /**
   * @param {{input: NodeJS.ReadableStream, output: NodeJS.WritableStream,
   *   handler: (method: string, params: any) => Promise<any>|any,
   *   timeoutMs?: number}} options
   */
  constructor({ input, output, handler, timeoutMs = 30000 }) {
    this.output = output;
    this.handler = handler;
    this.timeoutMs = timeoutMs;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = null;
    this.buffer = "";
    input.setEncoding("utf8");
    input.on("data", (chunk) => this._data(chunk));
    input.on("end", () => this.close(new Error("The extension process closed its connection.")));
    input.on("error", (error) => this.close(error));
    output.on("error", (error) => this.close(error));
  }

  _data(chunk) {
    this.buffer += chunk;
    let index;
    while ((index = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      this._message(msg);
    }
  }

  _message(msg) {
    if (msg.method !== undefined) {
      const reply = (payload) => { if (msg.id !== undefined) this._write({ jsonrpc: "2.0", id: msg.id, ...payload }); };
      Promise.resolve()
        .then(() => this.handler(msg.method, msg.params))
        .then(
          (result) => reply({ result: result === undefined ? null : result }),
          (error) => reply({ error: { code: -32000, message: String((error && error.message) || error), data: error && error.code ? { code: error.code } : undefined } })
        );
      return;
    }
    const waiter = this.pending.get(msg.id);
    if (!waiter) return;
    this.pending.delete(msg.id);
    clearTimeout(waiter.timer);
    if (msg.error) waiter.reject(new RpcError(msg.error.message, msg.error.code, msg.error.data));
    else waiter.resolve(msg.result);
  }

  _write(obj) {
    if (this.closed) return;
    try { this.output.write(JSON.stringify(obj) + "\n"); } catch (error) { this.close(error); }
  }

  request(method, params, { timeoutMs = this.timeoutMs } = {}) {
    if (this.closed) return Promise.reject(this.closed);
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const waiter = { resolve, reject, timer: null };
      if (timeoutMs > 0) {
        waiter.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new RpcError(`The extension did not answer ${method} within ${Math.round(timeoutMs / 1000)}s.`, -32001, { code: "TIMEOUT" }));
        }, timeoutMs);
        if (waiter.timer.unref) waiter.timer.unref();
      }
      this.pending.set(id, waiter);
      this._write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method, params) {
    this._write({ jsonrpc: "2.0", method, params });
  }

  close(reason) {
    if (this.closed) return;
    this.closed = reason instanceof Error ? reason : new Error(String(reason || "closed"));
    for (const waiter of this.pending.values()) { clearTimeout(waiter.timer); waiter.reject(this.closed); }
    this.pending.clear();
  }
}

module.exports = { Peer, RpcError };
