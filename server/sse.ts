export function formatSse(eventType: string, data: unknown): string {
  return `event: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`;
}

type Subscriber = {
  writer: WritableStreamDefaultWriter<string>;
  heartbeat: ReturnType<typeof setInterval>;
};

export class SseHub {
  private channels = new Map<string, Set<Subscriber>>();

  /**
   * Subscribe to a channel. Returns a ReadableStream to be sent as HTTP response.
   * Cleanup is triggered by the AbortSignal (request aborts when client disconnects).
   */
  public subscribe(channel: string, signal: AbortSignal) {
    const { readable, writable } = new TransformStream<string, string>();
    const writer = writable.getWriter();

    const heartbeat = setInterval(() => {
      writer.write(": heartbeat\n\n").catch(() => {});
    }, 15000);

    const subscriber: Subscriber = { writer, heartbeat };

    if (!this.channels.has(channel)) {
      this.channels.set(channel, new Set());
    }
    this.channels.get(channel)!.add(subscriber);

    signal.addEventListener("abort", () => {
      clearInterval(heartbeat);
      writer.releaseLock();
      this.channels.get(channel)?.delete(subscriber);
      if (this.channels.get(channel)?.size === 0) {
        this.channels.delete(channel);
      }
    });

    return readable;
  }

  public async broadcast(channel: string, message: string) {
    const subscribers = this.channels.get(channel);
    if (!subscribers) return;

    const writes: Array<{ sub: Subscriber; p: Promise<unknown> }> = [];
    for (const sub of subscribers) {
      writes.push({ sub, p: sub.writer.write(message) });
    }

    const results = await Promise.allSettled(writes.map(w => w.p));
    const dead: Subscriber[] = [];
    results.forEach((r, i) => {
      if (r.status === 'rejected') dead.push(writes[i].sub);
    });

    for (const sub of dead) {
      try { sub.writer.releaseLock(); } catch {}
      clearInterval(sub.heartbeat);
      subscribers.delete(sub);
    }
    if (subscribers.size === 0) {
      this.channels.delete(channel);
    }
  }

  public subscriberCount(): number {
    let count = 0;
    for (const [, subs] of this.channels) count += subs.size;
    return count;
  }
}

export const sseHub = new SseHub();
