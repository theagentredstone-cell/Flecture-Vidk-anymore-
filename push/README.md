# Fletcher's mail helper (notifications when Fletcher is closed)

An iPhone web app can't run in the background, so Fletcher can't ring a timer
while he's closed. This little helper can: Fletcher hands it each timer and
reminder, and it sends a notification to your phone at the right time (the
same way other apps send notifications). It runs free on Cloudflare.

## Set it up (once, about 5 minutes, works on your phone)

1. Add Fletcher to your Home Screen first (Safari, Share button, **Add to Home
   Screen**) and open him from there. iPhones only allow notifications for
   web apps on the Home Screen.
2. Tap this button:

   [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/theagentredstone-cell/Flecture-Vidk-anymore-/tree/main/push)

3. Make a free Cloudflare account (or log in), and let it connect to your
   GitHub when it asks. It makes a small copy of this folder in your GitHub
   and puts it online. Keep the name `fletcher-mail`. Tap **Deploy**.
4. When it's done, copy the address it shows. It looks like
   `https://fletcher-mail.YOUR-NAME.workers.dev`.
5. In Fletcher: **Settings > Notifications**, paste the address, tap
   **Turn on**, and tap **Allow** when your iPhone asks. Then tap **Send a
   test**.

That's it. Timers and reminders now pop up even when Fletcher is closed.

## Good to know

- Free: Cloudflare's free plan is far more than one person's reminders need.
- Private: the helper keeps only your phone's notification address and the
  reminders that haven't gone off yet (their text and time). Your Gemini key
  and your conversations never go to it.
- If you open Fletcher while a timer goes off, you may see both his alarm and
  a notification. That's normal.
- To stop: **Settings > Notifications > Turn off**. To remove the helper
  completely, delete the `fletcher-mail` Worker in your Cloudflare dashboard.

## Without the button

Cloudflare dashboard > **Workers & Pages** > **Create** > **Import a
repository** > pick your copy of Fletcher, and set the root directory to
`push`. Or, on a computer: `cd push && npx wrangler deploy`.

## How it works (for Claude and the curious)

- `worker.js`: Cloudflare's entry point; everything goes to one Durable Object.
- `mailroom.js`: the API (register a phone, schedule or cancel a letter, send
  a test) and the alarm that delivers due letters. It makes its own signing
  key (VAPID) the first time and keeps it.
- `webpush.js`: Web Push encryption (RFC 8291) and signing (RFC 8292) with
  plain WebCrypto.
- Tests: `npm test` in the main folder runs `dev/test-push.mjs` against a fake
  storage and a fake push service.
