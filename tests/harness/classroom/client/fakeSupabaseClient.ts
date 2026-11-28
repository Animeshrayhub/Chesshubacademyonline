/**
 * Minimal Supabase Realtime client (broadcast + presence) over Server-Sent Events, speaking to the
 * harness server. It reproduces the behaviours the classroom provider depends on:
 *  - channel(name).on(...).subscribe(cb) reports SUBSCRIBED / CHANNEL_ERROR / CLOSED
 *  - send() does NOT echo back to the sender (supabase-js `self: false`)
 *  - presence sync / join / leave
 *  - removeChannel() closes the connection
 */
let counter = 0;

class FakeChannel {
  state: 'closed' | 'joining' | 'joined' = 'closed';
  private handlers: Array<{ type: string; event?: string; cb: (p: any) => void }> = [];
  private es: EventSource | null = null;
  private presence: Record<string, any[]> = {};
  private sid = `sid-${Date.now()}-${++counter}`;
  constructor(private topic: string, private opts: any) {}

  on(type: string, filter: any, cb: (p: any) => void) {
    this.handlers.push({ type, event: filter?.event, cb });
    return this;
  }

  subscribe(statusCb?: (s: string) => void) {
    const key = this.opts?.config?.presence?.key || '';
    const es = new EventSource(`/rt/stream?topic=${encodeURIComponent(this.topic)}&sid=${this.sid}&key=${encodeURIComponent(key)}`);
    this.es = es;
    this.state = 'joining';
    es.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.kind === 'open') {
        this.state = 'joined';
        statusCb?.('SUBSCRIBED');
      } else if (d.kind === 'broadcast') {
        for (const h of this.handlers) {
          if (h.type === 'broadcast' && (h.event === '*' || h.event === d.event)) h.cb({ type: 'broadcast', event: d.event, payload: d.payload });
        }
      } else if (d.kind === 'presence') {
        this.diffPresence(d.state);
      }
    };
    es.onerror = () => {
      if (this.es !== es) return;
      this.state = 'closed';
      es.close();
      this.es = null;
      statusCb?.('CHANNEL_ERROR');
    };
    return this;
  }

  private diffPresence(next: Record<string, any[]>) {
    const prev = this.presence;
    this.presence = next;
    const call = (event: string, arg: any) =>
      this.handlers.filter((h) => h.type === 'presence' && h.event === event).forEach((h) => h.cb(arg));
    for (const k of Object.keys(next)) if (!prev[k]) call('join', { key: k, newPresences: next[k] });
    for (const k of Object.keys(prev)) if (!next[k]) call('leave', { key: k, leftPresences: prev[k] });
    call('sync', {});
  }

  presenceState() { return this.presence; }

  track(meta: any) {
    fetch('/rt/track', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ topic: this.topic, sid: this.sid, meta }) }).catch(() => {});
    return Promise.resolve('ok');
  }

  send(msg: { type: string; event: string; payload: any }) {
    fetch('/rt/send', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ topic: this.topic, event: msg.event, payload: msg.payload, sid: this.sid }),
    }).catch(() => {});
    return Promise.resolve('ok');
  }

  close() { this.es?.close(); this.es = null; this.state = 'closed'; }
}

export function createSupabaseClient() {
  return {
    channel: (name: string, opts?: any) => new FakeChannel(name, opts),
    removeChannel: (ch: FakeChannel) => { ch.close(); return Promise.resolve('ok'); },
  };
}
