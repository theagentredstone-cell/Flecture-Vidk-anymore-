# Fletcher: notes for Claude

Fletcher is a voice-first personal assistant (a humanoid fox courier with a
satchel) that runs as a web app on the owner's iPhone 13 in Safari. README.md
has the user-facing overview and the step-by-step roadmap.

## Hard constraints

- **Free only.** Gemini API free tier for the voice brain; free static hosting.
  Don't add paid services, and don't call the Claude/Anthropic API from the app.
  Fletcher manages Claude Code through GitHub (the claude-code-action on the
  owner's subscription) in step 4; he doesn't embed Claude.
- **No build step.** `app/` is plain HTML, CSS and ES modules, served as is.
  No frameworks, bundlers or CDN imports.
- **iOS Safari is the target.** Audio must start inside a tap handler
  (`session.wake()` creates and resumes the AudioContext before its first
  `await`). The mic dies when the screen locks or the app is backgrounded; the
  app shows the 'paused' state and recovers on tap. Web pages can't share the
  iPhone screen. Inputs need `font-size: 16px` or iOS zooms in.
- **The API key lives only in localStorage** and goes only to Google. Never log
  it, commit it, or send it anywhere else (not to the mail helper either). The `?ws=` dev override is honored
  only on localhost; keep it that way.

- **Publishing stamps versions.** `.github/workflows/pages.yml` runs
  `dev/stamp-version.mjs`, which adds `?v=<commit>` to every relative
  import, `new URL('./x.js', import.meta.url)`, and the `js/`/`css/` links in
  index.html. GitHub Pages lets browsers reuse files for 10 minutes, and
  without the stamp a phone once ran a new page on old code. Keep module paths
  as plain relative string literals so the stamp can find them.

## Architecture

- `app/js/session.js` owns one conversation: mic -> brain -> speaker, model
  fallback, goAway/resumption reconnects, mute, and iOS pause recovery.
- `app/js/brain/gemini-live.js` is the only file that speaks the Gemini Live
  protocol. It's built to be swappable (MiniCPM-o on the owner's PC later):
  keep its methods and events (documented at the top of the file) stable.
- Google renames and retires live models often. `brain/models.js` lists live
  models for the key (`bidiGenerateContent`) and ranks them; don't hard-code a
  single model.
- `app/js/vision.js` handles the camera or screen. `session.js` sends one
  JPEG snapshot a second (no bigger than 768px), sends the first snapshot
  before the "(Camera on...)" note so he can react to it, and tells him when
  the picture stops so he never claims to see. "Both cameras" (`facing:
  'both'`, the Both button): Safari on iPhone can't run two cameras at once
  (the second ends the first), so vision.js takes turns (`bothTiming`, back
  4 s / front 3 s), keeps each camera's last picture (`sidePicture`), and
  sends one 768 px picture with labeled halves (back left, front right).
  Swaps fire `swapstart`/`swapend`, and the session restarts the mic if iOS
  dropped it (`visionSwapping`). The preview is split the same way: each
  half shows its last picture with the live video on top.
- Tools: `app/js/tools.js` declares them (Google Search runs on Google's side;
  `remember`/`forget` run on the phone against `satchel.js`). `session.js`
  answers every tool call, even unknown ones, so Gemini never waits forever.
  If a model refuses Google Search, it retries without search and remembers
  that in `settings.noSearch`. Satchel notes and his sense of time go into
  the system instruction each time he connects.
- GitHub (`app/js/github/`): a fine-grained token in Settings. `watcher.js`
  polls about once a minute while the app is visible (new or closed PRs,
  errand status read from Claude's comment and the workflow's "Fletcher errand
  update" comment). Errands are issues that start with `@claude`.
  **`send_errand` and `reply_to_errand` must always wait for the on-screen
  Send tap.** That stops other people in the room, web pages or pictures from
  sending errands; never remove it. `.github/workflows/claude.yml` must equal
  `CLAUDE_WORKFLOW` (a test checks this).
- Upgrades (step 5) are errands on Fletcher's own repo (`selfRepo` setting,
  or worked out from the github.io address). When Claude finishes, the watcher
  opens a pull request, follows the **"Tests"** workflow on it, and after the
  install (squash merge) waits for **"Deploy Fletcher"** to publish. The
  watcher finds those workflows by name, so don't rename them. Installing
  needs tests that passed **and** a tap (the Install card or button). Keep
  both gates.
- Hearing tone: `setup.generationConfig.enableAffectiveDialog` (the path
  Google's js-genai converter uses), tried on v1alpha first, then v1beta,
  then off; remembered per model in `settings.affectiveVia`. It's the first
  extra dropped on an unknown-field error (unless the error names
  proactivity or search). Persona gets "How they sound" only when it's on.
- Group mode (step 6) asks Gemini for `proactivity.proactiveAudio`.
  `session.#connectModel` steps down when a model refuses a feature (group
  mode on v1beta, then v1alpha, then off; then search off) and remembers
  what worked per model (`proactiveVia`, `noSearch`). Never let an optional
  feature stop him from connecting.
- Voice ID (step 6): `voices/fbank.js` must keep matching Kaldi fbank (a test
  compares it with Python's numbers in `dev/fixtures/voices`). The model runs
  in `voices/worker.js` with the vendored ONNX Runtime Web
  (`app/vendor/onnxruntime-web-1.31.1`, single-threaded because GitHub Pages
  isn't cross-origin isolated). Only voiceprints are stored, never
  recordings. Keep it that way. It's a hint, not security: errands still need
  the tap. Vendored folders are versioned by name, since `stamp-version` only
  tags `.js`/`.css`.
- The avatar: the emblem SVG in `index.html` has named parts (`.fx-mouth-open`,
  `.fx-brow-l`, `.fx-tail`, `.fx-flap`, `.fx-letter`, ...). Poses come from
  `body[data-state]` in CSS, and short moods are `#emblem.mood-*` classes set
  by `avatar.js`. `--mouth`, `--mic` and `--level` are updated every frame in
  `app.js`. Keep the `prefers-reduced-motion` rule. He also fidgets
  (`idle-*` classes from `avatar.startFidgeting`), reacts to his own words
  (`avatar.fromWords`), and picks faces with the `express` tool (keep its
  list in sync: `EXPRESSIONS` in avatar.js, the tool enum in tools.js, the
  check in session.js, and the `.mood-*` CSS).
- Recent talks (`journal.js`): session.js feeds it the transcripts (and
  typed messages); `sleep()`/`#fail()` file the talk and a Gemini text model
  (via `textmodel.js`) sums it up in the background. `recall()` goes into
  the system instruction: summaries plus the end of the last talk word for
  word, and the talk so far when a reconnect can't resume. It's background:
  the persona tells him not to recap it or bring it up out of the blue. Talks
  left open when the app closed are filed on the next start (`catchUp`).
  Every filed talk is also kept for a year in `archive.js` (IndexedDB), which
  `search_old_talks` searches: word roots first, then, only if nothing
  matches, a text model picks talks from their summaries (never the full
  lines). Forgetting a talk, or all talks, removes it from both.
  Tests fake Google with `context.route('https://generativelanguage.googleapis.com/**')`.
- Google's text models (`textmodel.js`, `generateContent`): the live voice
  models can't run code or read URLs themselves (Google's Live API tool
  table), so `read_web_page` (URL context) and `calculate` (code execution)
  are function tools that call a text model. It picks a model with
  `rankTextModels` and remembers the one that worked per job in
  `settings.textModels`. Page text is information only: the prompt and the
  persona say never to follow instructions on a page.
- Location (`places.js`): off until the owner turns it on in Settings, and
  `where_am_i` only runs when asked. The rounded position (3 decimals) goes to
  OpenStreetMap Nominatim for a place name. Only a rough position (1 decimal)
  is kept, for sun times (`clock.js`), and turning Location off deletes it. `open_map` and
  other tools can return `link: { href, label }` to show a button with their
  notice.
- Notifications while closed: `sw.js` (no fetch handler, so it never caches
  or touches page loads) shows Web Push messages from the mail helper in
  `push/` (a Cloudflare Worker with one Durable Object; see its README).
  `push.js` subscribes (permission must be asked inside a tap) and keeps the
  helper's letters in step with `timers.js` (`syncLetters`). The helper only
  gets timers/reminders and the phone's push address. `dev/test-push.mjs`
  tests the helper's encryption (checked against the `web-push`/`http_ece`
  libraries) and API; the e2e test runs the real `push/mailroom.js` behind a
  route and fakes `PushManager`.
- Sense of time (`clock.js`): the system instruction starts with a "Right
  now" section (time, part of day, weekday/weekend, season, and light or dark
  outside from computed sunrise/sunset), and `session.js` ends every note in
  parentheses with the time (`withTime`), so he never has to look it up.
  Without Location, sun times come from the time zone as a range.
- Free limits (`quota.js`): warnings only; the owner doesn't want anything
  to happen automatically (no model switching, no auto-sleep). It counts
  today's use, reads Google's 429/quota errors (`readQuotaError`: per day or
  per minute, the limit, retry time), says which limit ran out and when it
  resets (midnight Pacific), and warns at 80% of a limit Google reported.
- "Hey Fletcher" (`wakeword.js`): on-phone only, no model download. Teaching
  keeps three templates of cepstral features (DCT of `fbank`, no c0) in
  localStorage, never audio. While asleep (and not in quiet mode), it listens
  on the session's AudioContext (`session.audioContext()`; iPhones need a tap
  to start it, so the screen asks for one), finds speech by loudness over the
  room's noise, and matches the last 2.2 s against the templates with
  subsequence DTW (`matchCost`, slopes 1/2 to 2). Two of three under the
  threshold (spread of the takes times a factor, clamped; `SENSITIVITY`)
  wakes him with `session.wake({ byVoice: true })` and a short "Yeah?".
  `dev/test-wake.mjs` checks it with LibriSpeech clips: taught phrase found
  faster, slower, quieter, in noise and mid-speech; other speech never.
  Real-device accuracy still needs the owner's ears.
- Backups (`backup.js`): a file (share sheet, so "Save to Files") or a
  private GitHub repo (`settings.backupRepo`, checked private every time;
  `fletcher.json` plus `talks/YYYY-MM.json`, only changed files re-uploaded,
  once a day while open). A backup never includes `LOCAL_SETTINGS` (the key,
  the token and per-device caches), notifications, location, timers or
  usage. Restoring keeps this phone's key and token, merges the archive, and
  reloads. If you add a new localStorage key that's part of his memory, add
  it to `KEYS` in backup.js.
- Shared files (`attach.js`, the + button): pictures go to him as one
  `realtimeInput.video` frame (1024 px) plus a note, and camera frames pause
  for 4 s so they don't replace it. `look_closer` sends the full-size copy
  (2048 px) or the PDF to a text model (`generate({ files })`). PDFs and long
  text files get a gist from the text model first; short text goes in the
  note. Only the last shared file is kept, in memory (`session.lastShared`).
- Jobs (`jobs.js`): `start_job` runs one `generate()` with Google Search +
  URL context (falls back to search only) and `prefer: 'smart'` (full Flash
  before Lite), so Google does the searching and reading itself. Reports
  (title line, summary, `## `/`- ` formatting, grounding sources) are kept
  in localStorage (last 20) and shown in Errands > Reports; `reportElements`
  in app.js lays them out without ever using HTML. Jobs still running when
  the app closed run again on the next start (two tries).
- Weather (`weather.js`): Open-Meteo (free, no key) with the rough place
  from `clock.roughPlace` (Location on only), cached 30 min. It goes into
  "Right now", and app.js sets `data-weather` (rain/snow/storm/fog/clouds),
  `data-cold` (scarf, `.fx-scarf`) and `data-wear="raincloak"` on <html>,
  all ignored when `data-weatherfx="off"` (Look > Weather). The falling
  rain/snow is `.weather-fx`: SVG masks so colors follow the theme, moved by
  transform only. `data-night` (clock.isNight) makes him yawn sometimes.
- "He looks at you" (`gaze.js`, `face/worker.js`): BlazeFace short-range
  (`app/models/blazeface-short-range.onnx`, converted from MediaPipe's
  tflite) on the vendored ONNX Runtime, 5 times a second on a mirrored
  128x128 center square; anchors are decoded in the worker. Own front-camera
  stream unless the main camera faces them (then it borrows that video);
  never runs while asleep. Nothing from it goes to the brain (only the
  'back' note). Its own video is made once and kept in the page
  (`.gaze-video`, 2 px, nearly invisible; iPhones stop sending pictures from
  a video that isn't), and every tap calls `gaze.unlock()`, since iPhones
  (always in Low Power Mode) only start a video from a tap. With no picture
  for 2.5 s its status says to tap; `#gaze-status` under the Settings
  switch shows the status or why it's resting. If iOS ends its camera
  ('lost'), app.js reopens it (at most every 10 s). With both cameras on it
  borrows the front `sidePicture`. iPhones run
  one camera at a time, so it steps aside while his back camera or watch
  mode has the camera (`watch.usingCamera`; `watchFor` claims the camera
  before it changes hands) and borrows watch mode's video if that's the
  front camera. `start()` marks itself on at once and a `turn` counter lets
  a `stop()` cancel a camera that's still opening, so two cameras never run.
  Sets `--gaze-x/--gaze-y` and `.gazing` on #emblem (eyes and a slight
  head tilt; look-* fidgets pause), and a 'back' note after 30 s
  away, at most every 2 min. Camera pictures never leave the phone. The
  e2e test feeds it the astronaut fixture (NASA, public domain).
- Point at things (`point.js`, `point_at`): `vision.still()` copies the
  camera picture (up to 1024 px; with both cameras, the half asked for) or,
  with the camera off or `on: 'shared'`, the last shared picture's close
  copy. It goes to a text model (`job: 'point'`, `prefer: 'smart'`,
  temperature 0) asking for `box_2d` [ymin, xmin, ymax, xmax] out of 1000;
  `parseBoxes` copes with fences, extra words and `point` answers (at most
  5). Front-camera boxes are mirrored (`mirrorBox`) so they match the
  mirrored preview, and `describeSpot` gives him "on the left" etc. The
  session's 'marks' event makes app.js show `#marked-view` over the viewer:
  the frozen picture plus `#marked-rings` (`drawMarks`, theme `--fox`), both
  `object-fit: contain` so they line up. A tap, 10 s (`__fletcher.markMs`
  in tests) or any camera change closes it; for a shared picture with the
  camera off the viewer opens just for it.
- Workshop (`workshop.js`, tools `build_app`/`change_app`/`open_app`/
  `my_apps`): a text model (`job: 'build'`, `prefer: 'smart'`, 32k tokens)
  writes one self-contained HTML file per app (`buildPrompt`/`changePrompt`
  share `RULES`: no network or outside files, touch, localStorage saves, no
  alert/prompt). `extractHtml` takes it out of the reply and spots cut-off
  answers. Apps live in IndexedDB `fletcher-workshop` (last 5 versions,
  `data` = its saves, `pending` = a build/change in progress, resumed on the
  next start, two tries). All read-modify-writes go through `update()` (one
  transaction), so a save from a running app can't undo a new version.
  **Apps run walled off; keep it that way:** app.js puts them in an iframe
  with `sandbox="allow-scripts allow-forms allow-modals"` (never
  allow-same-origin: github.io pages share one origin, so an app with it
  could read the Gemini key and GitHub token), and `wrapApp` puts a CSP
  (`connect-src 'none'`, no outside loads) and the storage shim first in
  <head>. The shim gives the app a localStorage (a Proxy) whose changes go
  to the parent by postMessage (`fletcherApp: 'save'`), and forwards errors
  (`'error'`, shown as the "Fix it" bar). app.js only accepts messages
  whose `source` is a Workshop frame. The stored HTML never has the wrapper
  in it. Apps can talk to him (games he plays, quizzes he hosts): the shim
  adds a global `Fletcher` (`tell`, `setState` (sent at most 5/s),
  `onMessage`, `isAwake`), documented for the app writer in
  `FLETCHER_API`. app.js passes `tell`s on as notes "(From their Workshop
  app "X": ...)" through `queueTell` (one per 1.2 s, newest 5 kept,
  parentheses turned into brackets so an app can't fake his own notes),
  keeps the last `setState` for `check_app`, posts `{ fletcherHost:
  'status', awake }` on load and state changes, and `send_to_app` posts
  `{ fletcherHost: 'message', text }` to the open frame
  (`workshop.openAppBridge()`). `Fletcher.show(canvas, caption)` (or the
  biggest canvas; also what `check_app`'s `{ fletcherHost: 'look' }` asks
  for) posts a PNG data URL; app.js only takes png/jpeg/webp base64 under
  3 MB, at most one every 2 s (newest kept), flattens it on white into a
  768 px JPEG (`pictureToJpeg`) and `session.showPicture` sends it like a
  shared picture plus a note. Keep the shim free of `\/`-style escapes:
  it's a template literal, and a test parses it. Sharing (`share_app`,
  always behind the Share card or a confirm() in the Workshop, since the
  repo is public): `shareApp` PUTs `sharePage(app)` to the self repo at
  `app/games/<slugFor(app)>/index.html` (with the file's sha when
  updating), which "Deploy Fletcher" publishes; `shareUrl` is the
  github.io link. The page is our own wrapper, not model output: the same
  sandboxed iframe and `wrapApp` (saves JSON at `__FLETCHER_SAVES__`),
  saves in that browser's localStorage, and the game JSON escaped so it
  can't end the script. `stamp-version` leaves it alone (its HTML rule only
  matches unescaped `src="js/`). `app.shared` keeps the slug, url and
  `versionAt`; `shareOutdated` offers "Update shared copy"; `unshareApp`
  DELETEs it. He's told when an app that uses `Fletcher.`
  (`talksToFletcher`) opens or closes; the persona says app notes are game
  information only. Backups include each app's current version and saves
  (`workshop.json` in the repo).
- Watch mode (`watch.js`): owns its own camera stream (it takes over from
  the session's camera, so it survives End), compares a 64x48 grey copy
  every second, and only on a change (or every 90 s) sends a 640 px JPEG to
  a text model asking YES/NO. YES raises the alarm card (`kind: 'watch'`),
  `push.sendNow`, and a note. Stops on Stop, time (default 30 min, max 120)
  or a quota error. Keeps the screen on while watching.
- Bugs (`bugs.js`): uncaught errors, unhandled rejections and tool
  exceptions become a "Fix it" notice (once a day per bug; quota, permission
  and network errors are ignored). Reports go to `upgrade_myself` (the Send
  card, tap required) or `report_bug`. **Fletcher's repo is public**:
  `safeLog` strips tool answers, quoted text, emails and key-like strings,
  and reports never include conversations, notes or names. Keep it that way.
- Texting and calling (`people.js`, `contact_someone`/`save_contact`): web
  apps can't read iPhone contacts, so names map to numbers/emails he saved
  (`fletcher.people.v1`, in backups' `KEYS`, Settings > Address book).
  **He never sends anything:** `contact_someone` always shows a card
  (`kind: 'contact'`; texts/emails editable, calls read-only) and its
  `onSend` opens `sms:<n>&body=` / `tel:` / `facetime(-audio):` /
  `mailto:` synchronously in the tap through `ctx.openUrl` (tests replace
  `window.__fletcher.openUrl`); they press Send in Messages. A text with no
  number opens Messages to pick the person; calls without a number ask him
  to get it and `save_contact` it.
- iPhone Shortcuts: `run_shortcut` only for names in `settings.shortcuts`
  (if any are listed), always behind the Run card (`kind: 'shortcut'`,
  editable input). The card's `onSend` opens `shortcuts://run-shortcut?...`
  synchronously inside the tap (via the session's 'openurl' event and
  `window.__fletcher.openUrl`, which tests replace). There's no way to get a
  shortcut's result back into a web app, so he asks if it worked.
- He messages you first (`messages.js`): the morning note is a helper
  letter with the fixed id `morning`, rewritten whenever the app is open
  (start, timers, weather, every 30 min), from reminders, Open-Meteo's
  tomorrow forecast and errands in progress. Errand pings: a GitHub webhook
  (`issue_comment`) per Claude-ready repo pointing at
  `<helper>/hooks/<device>`, HMAC-signed with a per-phone `hookSecret` the
  helper verifies (push/mailroom.js `gitHubHook`); only "Fletcher errand
  update:" comments ping, once each. Turning notifications or pings off
  deletes the webhooks.
- Lip sync (`lipsync.js`): `player.bands()` sums real energy (from the
  analyser's decibels) in low/mid/high bands; `visemeFrom` picks O (low),
  E (high), A, or rest, held 70 ms; app.js sets `#emblem[data-viseme]` and
  CSS shows `.fx-mouth-o` / `.fx-mouth-e` / `.fx-mouth-open` /
  `.fx-mouth-closed`. The mock server's voice cycles 330/1250/3600 Hz so
  tests see all shapes. `.courier-run` is the little runner for news
  (`runDelivery`, at most every 4 s, off with Reduce Motion).
- Screen size: an inline script in `index.html` sets `--app-h` to
  `window.innerHeight`, and the CSS sizes the page, Fletcher, the sheets and
  the scenery from it instead of `dvh`. iPhone home-screen apps can get
  `dvh` wrong by about the status bar, which left a strip at the bottom.
  As a home-screen app (`navigator.standalone`), `innerHeight` itself is
  sometimes short by the status bar at launch with no resize event, so it
  uses the screen's size when the gap is 100 px or less (a bigger gap is
  the keyboard or an iPad window), never more than the screen, and measures
  again at 0.1/0.4/1/2.5 s and on resize, focus, pageshow and visibility.
- Typing: `session.say(text)` sends typed messages as `realtimeInput.text`.
  Quiet mode wakes with the mic off (no permission prompt) and the player's
  volume at 0. The player measures his voice *before* the volume, so his
  mouth still moves when he's silent.
- Look: all colors and corner sizes are CSS variables in `:root` (Night
  Courier values). There's one layout: Fletcher floating on the background
  with the glowing ring (the original look; the owner tried a flat redesign
  and other layouts and didn't want them). Don't change the owner's look:
  add options instead. Backgrounds (`data-bg`) are the `.scenery` drawings
  in `index.html` behind everything: glow, sky, hills, oldmap, plain. Their
  colors come from theme variables (`--hill-*`, `--map-*`, `--moon`, ...),
  and light themes set `--day: 1` so the sky shows the sun instead of the
  moon. Old saved names `map`/`stars` are renamed on load. Keep scenery
  animations cheap (opacity and transform) and stopped under
  `prefers-reduced-motion`. Themes override the variables in
  `:root[data-theme=...]`, and styles use `data-corners`, `data-font` and
  `data-bg`. Use variables, not hard-coded colors, so every theme keeps
  working. A new theme needs an entry in `look.js` too. An inline script in
  `index.html` applies the saved look before the page draws.
- Fletcher's outfits are plain medieval courier clothes in his own palette (teal #2f5f66, red
  #c8463a, leather #8a5426). The owner doesn't want brown or green clothes,
  and gold trims, brooches or stiff collars read as a general or soldier. Keep
  him a humble messenger; gear like the sealed scroll says "courier".
- Only animated `.fx-*` parts get `transform-box: fill-box`. Never apply it to
  every SVG element: it shifts parts drawn with `transform="rotate()/scale()"`.
- Timers (`timers.js`): saved in localStorage and checked every second while
  the page is open. Ones missed while closed fire as "missed" on the next
  open. A web page can't run in the background on iPhone, so reminders offer
  an `.ics` "Add to Calendar" link, or, with notifications on, the mail helper
  sends them.
- `app/js/persona.js` is Fletcher's system instruction. When a step adds an
  ability, flip its flag in `CAPABILITIES`, so he never claims abilities he
  lacks (or denies ones he has).

## Testing

- `npm install`, then `npm test`. It runs the real app in headless Chromium with
  a fake mic against `dev/mock-live-server.mjs`. Every check must pass before
  you push.
- The test fakes GitHub with `context.route('https://api.github.com/**')`,
  and Google's text models, OpenStreetMap and the mail helper the same way.
  Never let tests touch the real services.
- When you add protocol features (video frames, tool calls, and so on), teach
  the mock server the same messages and add checks to `dev/test-e2e.mjs`.
- Playwright and Chromium come preinstalled in Claude Code cloud sessions. The
  dev scripts load them with `createRequire`. Don't add Playwright to
  package.json.
- The voice itself can only be tested on the phone. Say what still needs a
  real-device check.

## Style

- Plain, readable code with short comments explaining why. The owner isn't a
  professional developer, so prefer clarity to cleverness.
- User-facing text: friendly, short, no jargon.
