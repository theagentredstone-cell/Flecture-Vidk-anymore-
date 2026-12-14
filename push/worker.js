// Fletcher's mail helper: a tiny free Cloudflare Worker that sends your
// timers and reminders to your phone as notifications, even when Fletcher is
// closed. (A web page on iPhone can't run in the background, so something
// online has to send them at the right time.)
//
// Setup: see README.md in this folder. Everything lives in one Durable Object
// ("the mailroom"), whose alarm wakes it exactly when the next letter is due.
//
// API (JSON; the phone keeps its device id and secret):
//   GET    /                          -> { ok, name }
//   GET    /key                       -> { publicKey }  (for subscribing)
//   POST   /devices                   { subscription, subject } -> { device, secret }
//   DELETE /devices/:device           (Authorization: Bearer <secret>)
//   POST   /devices/:device/test      sends a test notification now
//   PUT    /devices/:device/letters/:id  { at, title, body, url, tag }
//   DELETE /devices/:device/letters/:id

import { DurableObject } from 'cloudflare:workers';
import { handle, deliverDue, json, CORS } from './mailroom.js';

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const room = env.MAILROOM.get(env.MAILROOM.idFromName('main'));
    return room.fetch(request);
  },
};

export class Mailroom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.storage = ctx.storage;
  }

  async fetch(request) {
    try {
      return await handle(this.storage, request);
    } catch (e) {
      return json({ error: e.message || String(e) }, e.status || 500);
    }
  }

  async alarm() {
    await deliverDue(this.storage);
  }
}
