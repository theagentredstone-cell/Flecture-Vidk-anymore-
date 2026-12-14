// An in-memory stand-in for a Cloudflare Durable Object's storage, for tests
// of Fletcher's mail helper (push/mailroom.js).
export class FakeStorage {
  constructor() { this.map = new Map(); this.alarmAt = null; }
  async get(k) { return structuredClone(this.map.get(k)); }
  async put(k, v) { this.map.set(k, structuredClone(v)); }
  async delete(k) { for (const key of [].concat(k)) this.map.delete(key); }
  async list({ prefix = '' } = {}) {
    return new Map([...this.map].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, structuredClone(v)]));
  }
  async setAlarm(t) { this.alarmAt = t; }
  async deleteAlarm() { this.alarmAt = null; }
}
