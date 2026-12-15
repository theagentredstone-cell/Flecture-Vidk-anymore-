# Fletcher

Fletcher is a personal AI assistant you talk to out loud. He's a humanoid fox
courier with a satchel: funny by default, serious when it matters.

He runs as a web app on your phone. You talk, he answers out loud, and you can
cut him off mid-sentence like a real conversation. Turn on the camera and he
can see what you're looking at. He can search Google, and he keeps notes in his
satchel so he remembers you next time. He keeps an eye on your GitHub projects
and can send errands to Claude Code, and he can even get Claude to upgrade his
own code (with your OK). His voice comes from Google's Gemini Live API on the
free tier.

**Open him here:** <https://theagentredstone-cell.github.io/Flecture-Vidk-anymore-/>

## Status: all six steps built

| Step | What he can do | Status |
| --- | --- | --- |
| 1. Talk | Live voice chat you can interrupt, his personality, voice picker, mute, captions | **Done** |
| 2. See | Phone camera (front and back), your computer screen | **Done** |
| 3. Search and satchel | Google Search, memories saved on your phone | **Done** |
| 4. Errands | Watches your GitHub projects; sends Claude Code errands and tells you when they're done | **Done** |
| 5. Self-editing | Asks Claude Code to upgrade his own code; you approve each change | **Done** |
| 6. Group chats | Group mode (stays quiet unless talked to) and voice ID (knows who's talking) | **Done** |

**Bonus: Fletcher comes alive.** His mouth moves when he talks, his ears perk
up when you talk, and he has faces: happy, thinking, surprised, worried and
sleepy (with Z's). He fidgets on his own (glances around, flicks an ear,
tilts his head), his face reacts to his own words ("haha" makes him laugh),
and he can pick expressions himself: wink, laugh, sad, embarrassed, excited,
proud, confused, mischief, nod and shake. His tail wags on good news, his satchel opens when he saves
a memory, and a letter pops out for deliveries.

Later: MiniCPM-o running on your own PC instead of Gemini, and a real iPhone
app for always-on listening.

## Using him on an iPhone

1. Get a free Gemini API key at <https://aistudio.google.com/apikey>.
2. Open <https://theagentredstone-cell.github.io/Flecture-Vidk-anymore-/> in
   **Safari**.
3. Tap **Add my key**, paste the key, and tap **Done**.
4. Tap **Wake**, allow the microphone, and start talking.
5. Optional: tap Share, then **Add to Home Screen**, so he opens like an app.

Tips:

- **Keep the screen on and Fletcher open.** iPhones cut off the mic when the
  screen locks or you switch apps. If that happens, tap the screen to bring him
  back.
- **Headphones help.** Without them, he can sometimes hear himself.
- **Mute** (the mic button) really turns the mic off. The iPhone's orange mic
  dot goes away.
- **Camera:** tap the camera button and he sees what the back camera sees. The
  round-arrows button switches to the front camera. He gets one picture a
  second, and the preview shows exactly what he sees.
- **Both cameras:** tap **Both** on the camera view and he sees the back and
  front cameras together, as one picture with two halves (back on the left,
  you on the right). iPhones can't run two cameras at once, so they take
  turns every few seconds. Each half shows that camera's newest picture. Tap
  **Both** again to go back to one camera.
- **Screen sharing** only works on a computer (iPhones don't allow it). Open
  Fletcher in a computer browser and tap the screen button.
- Pictures use up the free Gemini allowance faster than talking does, so turn
  the camera off when you don't need it.
- **Search:** ask about anything current, like weather, news or scores. Links
  to his sources show up under his answer.
- **Satchel:** say "remember that..." and he saves a note. Say "forget
  that..." to remove it. A line on screen shows every note he saves or
  removes, and Settings lists everything in the satchel so you can delete
  notes yourself.
- **Recent talks:** he remembers your last few talks, so tapping End and
  waking him again doesn't wipe his memory. After each talk, Google's free
  text model sums it up in a few lines (with your key), and next time he gets
  those plus the last few lines of your last talk, as background he won't
  bring up out of nowhere. Settings, under Recent talks, shows what he
  remembers: tap x to delete one, or turn it off. Saved only on your phone.
- **Old talks:** he keeps a year of talks and looks through them when you
  ask, like "what did I tell you about the treehouse?" or "what did we talk
  about last Tuesday?". He searches for the words first. If that finds
  nothing, Google's text model reads the short summaries to find the talk you
  mean. **Forget all talks** in Settings clears everything.
- **Free limits:** Google's free plan has daily limits. Fletcher counts
  today's use (Settings, Free use today), gives you a heads-up when you're
  near a limit Google has told him about, and says clearly when one runs out
  and when it resets (midnight Pacific). It's only a warning: nothing else
  changes.
- **Hey Fletcher** (Settings): tap **Teach him** and say "Hey Fletcher"
  three times. After that, while he's asleep with the app open, say "Hey
  Fletcher", wait for the chime, and talk. It all happens on your phone
  (only numbers describing the sound are kept, never recordings), so it uses
  none of the free limits. It works best for the voice that taught him. The
  screen stays on while he listens, so a charger helps. If he wakes by
  accident, set Sensitivity to Picky; if he misses you, try Easy.
- **Backup** (Settings): his memory lives only in the app, so back it up.
  **Save a backup file** puts one in the Files app (iCloud Drive carries it
  to a new phone), and **Restore from a file** brings it back. For automatic
  daily backups, make a *private* GitHub repo called `fletcher-backup`, give
  your Fletcher token access to it (Contents: Read and write), and pick it
  under **Daily backup to GitHub**. Fletcher refuses public repos. Your
  Gemini key and GitHub token are never in a backup.
- **Pictures, screenshots and files:** while he's awake, tap **+** next to
  the typing box and pick a photo, take one, or pick a file (PDF or text). He
  sees pictures right away, and for small text he takes a closer look at
  full size. PDFs are read by Google's text model, so he knows what they say
  and can check details. This is also how to show him your phone's screen:
  take a screenshot and share it.
- **Jobs:** give him a bigger task, like "find the best budget mic under
  $50" or "make study notes from this PDF". His research helper (Google's
  text model with Google Search) works on it in the background for a minute
  or two while you keep talking, then he tells you the answer and a **Report
  ready** line shows up. Tap **Open** for the full report with its sources.
  Reports are kept in Errands, under Reports.
- **Real weather:** with Location on, Fletcher knows the weather where you
  are without searching (from Open-Meteo, free, which only gets your rough
  position). Rain, snow, fog or a storm shows over the background, and he
  dresses for it: a warm scarf when it's cold, his rain cloak when it's wet.
  Late at night he's sleepy and yawns now and then. Settings > Look >
  Weather turns the weather effects and outfits off.
- **He looks at you** (Settings, off until you turn it on): while he's
  awake, his eyes follow your face using the front camera, and if you walk
  away for a while he notices when you're back. It all happens on your
  phone (Google's small BlazeFace model): the camera pictures never leave
  it, and his brain doesn't get them either; only his eyes move. It works
  with his camera off. If his camera is on and facing you (or Both is on),
  he uses that; with just the back camera, he looks ahead. A line under the
  switch in Settings says what it's doing ("He sees you", "Looking for
  you"...). If it says no picture is coming, tap the screen once: iPhones,
  especially in Low Power Mode, only start a video after a tap.
- **Point at things:** with the camera on, ask "where's my charger?" or
  "which button do I press?" and he circles it on your screen. The picture
  freezes for a few seconds with rings around it; tap it to go back to the
  live camera. It works on a picture you shared with the + button too. It
  uses one free Google text-model request each time.
- **Workshop:** ask "make me a game where a fox dodges arrows" (or a quiz,
  a tracker, a timer...) and about a minute later it's in the Workshop (the
  wrench button at the top). Tap Open to play it full screen; "Fletcher" at
  the top goes back. Say "make the fox faster" while it's open and the new
  version replaces it; the Workshop has Undo for the last change, and a
  "Fix it" bar shows if an app breaks. You can also type an idea in the
  Workshop. Google's text model writes the apps (free, with your key: each
  build or change uses one request), and they're best as small, one-screen
  games and tools. They run on your phone, offline, walled off: they can't
  see your key, token or his memory, and can't use the internet. Their saves
  are kept, and backups include them.
- **Play games with him:** Workshop apps can talk to Fletcher while they're
  open. Ask for "tic-tac-toe against Fletcher" or "a quiz show that
  Fletcher hosts" and he takes his turns, asks the questions, keeps score
  and cheers (or trash-talks). For a game you already have, say "let
  Fletcher play against me". The app only sends him game news, at most
  about one note a second, and he can only send the app his moves.
  Games can also show him their screen (at most one picture every 2
  seconds), so he can guess your drawing, rate it, or help with a level;
  ask "what do you see?" and he looks.
- **Share your games:** say "share my fox game" (or tap Share in the
  Workshop), then tap Share on the card. Fletcher puts it on your GitHub
  project and gives you a link (Send link opens the share sheet); it works
  about two minutes later, on any phone. Friends' saves stay on their phone.
  Your GitHub project is public, so leave anything private out of shared
  games. It needs GitHub connected in Settings, and the token needs
  "Contents: Read and write" on Fletcher's repo. "Stop sharing" takes it
  down.
- **Texting and calling:** "text Mom I'm running late", "call Jake",
  "FaceTime Grandma", "email Coach". A card shows what he wrote (you can
  change it); your tap opens Messages, Phone, FaceTime or Mail with it all
  filled in, and you press Send there. He can't send anything himself. Web
  apps can't see your iPhone contacts, so tell him a number once ("Mom's
  number is...") and he keeps it in his address book (Settings > Address
  book, on this phone and in backups). Opening another app puts him on
  hold; tap him when you're back.
- **Watch mode:** turn the camera on, point it at something, and say "tell
  me when the water boils" or "when the delivery truck shows up". A bar
  shows what he's watching for, and it keeps going after you end the chat.
  The phone notices when the picture changes and only then asks Google's
  text model if it happened (plus a slow look every minute and a half).
  When it does: the alarm, a notification if you have those set up, and he
  tells you. It stops after 30 minutes unless you ask for longer, or when
  you tap **Stop**.
- **He fixes his own bugs:** when something in his app breaks, a line with
  a **Fix it** button shows up. It fills in a bug report for Claude (the
  error, where in the code it happened, the version, and a log with
  everything personal removed, since Fletcher's repo is public). You see
  the exact text and tap Send, like any upgrade. You can also just tell him
  "something's broken" and he'll get a fix ready.
- **He hears how you sound** (Settings, on by default): on Google voice
  models that can, he picks up your tone of voice, so he's calmer when you
  sound stressed and matches your energy when you're excited. If a model
  can't, he connects without it and remembers that.
- **iPhone Shortcuts:** he can run your Shortcuts (real alarms, texts,
  music, lights) after you tap Run. See [iPhone Shortcuts](#iphone-shortcuts).
- **He messages you first** (needs Notifications): a **morning note** at the
  time you pick (the day's reminders, the forecast, errands in progress),
  and a **ping when Claude finishes an errand**, even with Fletcher closed.
  See [push/README.md](push/README.md#morning-note-and-errand-pings).
- **Livelier animation:** his mouth takes the shape of the sound he's making
  (a round "oh", a wide "ee", an open "ah", closed between words), he nods
  on the strong beats, sways a little while talking, leans in while
  listening, and raises his eyebrows when he asks something. When news
  arrives (a finished errand, a report), a little Fletcher runs across the
  screen with a letter.
- **Voice:** Settings, then Voice. Puck is the default; Fenrir, Sadachbia,
  Achird and Zubenelgenubi are worth a try too.
- **Which version do I have?** It's at the bottom of Settings. After an
  update, fully close Fletcher and open him again.
- **Look** (Settings, top): pick a color theme (Courier, Night Courier, Fox
  Fire, Orange Crush, Sunset Run, Autumn Day, Forest Path, Neon Arcade), then
  mix in corners (round, soft, sharp), a font (normal, bubbly, typewriter,
  storybook), a **background** (Glow: soft lights that breathe and swell
  when he talks; Sky: stars, a moon and shooting stars on dark themes, sun
  and clouds on light ones; Hills: rolling hills, a winding road and a
  castle; Old map: coastlines, a compass and his route marching to the X;
  or Plain), Fletcher's outfit (plain medieval courier
  clothes: Tunic, Courier or Rain cloak, with a sealed scroll in his
  satchel), and whether he has eyebrows. It changes right away. **Surprise
  me** picks a random combo, and **Back to normal** undoes it all.
- **Timers and reminders:** "set a timer for 20 minutes for the pasta", or
  "remind me at 6:30 to feed the dog". They show under Fletcher with a
  countdown (tap x to cancel). When one goes off, he chimes, shows a banner
  and says it. On their own they only go off while Fletcher is open (anything
  missed shows when you open him again), so either turn on **Notifications**
  (below) or tap **Add to Calendar** so your iPhone reminds you even when
  he's closed.
- **Notifications** (Settings): timers and reminders pop up on your lock
  screen even when Fletcher is closed. It needs Fletcher on your Home Screen
  and a free helper you set up once on Cloudflare, from your phone, with one
  button. See [push/README.md](push/README.md).
- **Location** (Settings, off until you turn it on): ask "what's open near
  me?" or "how do I get to the library?" and he checks where you are. "Open
  in Maps" buttons open directions or a map search in Apple Maps. He only
  checks when you ask, and the place name comes from OpenStreetMap.
- **Sense of time:** he always knows the time, the part of the day, weekday
  or weekend, the season, and whether it's light or dark outside (from real
  sunrise and sunset times; exact with Location on, a rough range without).
  Every note he gets during a talk carries the time, so it stays fresh.
- **Links:** type or paste a link and ask about it. He opens the page and
  tells you what it actually says.
- **Exact math:** tips, splitting a bill, unit conversions, days until a
  date. He has Google run a small program, so the answer is exact (it shows
  under him as "Worked out: ...").
- **Quiet mode** (Settings): for when you can't talk out loud. He wakes up
  with the mic off and his voice silent; you type in the box and read his
  replies in the captions. The speaker button turns his voice back on, and
  the mic button lets you talk. You can type to him any time he's awake, in
  any mode.
- **Group mode** (Settings): when several people are around, Fletcher only
  talks when someone talks to him (says "Fletcher") or has something useful
  to add. It starts the next time he wakes up, and the status shows
  "(group)". Some voice models can't do it; if so, he tells you.
- **Voices** (Settings, then Voices): type a name, tap **Record**, and read
  the sentence out loud. Tick **This is me** for your own voice. After that,
  Fletcher puts names on captions, knows who asked for an errand, and can
  answer "who just said that?". The first time, he downloads a 26 MB voice
  model (plus 15 MB of code to run it), and it's kept on the phone after that.
  It's a best guess: it works best on a few seconds of clear speech, and it's
  not a lock. The Send tap is still what protects errands.
- **Something wrong?** Open Settings, then Diagnostics, tap **Copy log**, and
  paste it to Claude.

## iPhone Shortcuts

Fletcher can run Shortcuts from Apple's Shortcuts app, so he can do real
things on your phone: set real alarms, send texts, play music, turn lights
off. Each time, a **Run** card shows what he'll run (you can change the text
it passes) and nothing happens until you tap **Run**. Then the Shortcuts app
opens for a moment; tap **◀ Fletcher** at the top left to come back.

1. Make the shortcut in the Shortcuts app (recipes below).
2. In Fletcher: **Settings > iPhone Shortcuts**, type its exact name (one
   per line).
3. Ask him: "set an alarm for 7", "text Mom I'm on my way", "lights off".

Recipes (Shortcuts app, tap **+**, then **Add Action** and search for each):

- **Set alarm**: *Get Dates from Input* (set it to *Shortcut Input*), then
  *Create Alarm* with the time set to *Dates*. Name it `Set alarm`. Fletcher
  passes the time, like "7:00 AM".
- **Text Mom** (or anyone): *Send Message*, with the message set to
  *Shortcut Input* and the recipient set to that person. Name it `Text Mom`.
  It shows you the text before sending unless you turn off *Show When Run*.
- **Lights off**: *Control Home*, pick the lights, set them off. Name it
  `Lights off`.
- **Play music**: *Play Music* with a playlist you like. Name it
  `Play music`.

## Connecting GitHub (step 4)

### Part A: let Fletcher watch your projects (on your phone)

1. Open <https://github.com/settings/personal-access-tokens/new>. If the page
   looks cramped, tap **aA** and choose **Request Desktop Website**.
2. **Token name:** Fletcher. **Expiration:** pick any (90 days is fine).
3. **Repository access:** All repositories, or only the ones Fletcher should
   see.
4. Under **Repository permissions**, set:
   - **Issues:** Read and write (errands are GitHub issues)
   - **Pull requests:** Read and write (upgrades are opened and installed as
     pull requests)
   - **Contents:** Read and write (needed for "Add Claude" and for installing
     upgrades)
   - **Workflows:** Read and write (only needed for "Add Claude")
   - **Actions:** Read-only (so he can see whether an upgrade's tests passed)
   - **Secrets:** Read-only (optional: lets Fletcher check whether the Claude
     token secret is set; secret values can never be read)
5. Tap **Generate token** and copy it.
6. In Fletcher, open Settings, paste it under **GitHub token**, and tap
   **Connect**.

Now Fletcher tells you when pull requests show up or close (including ones
Claude Code makes), and he can read you what the agent wrote. The 📦 button
shows everything.

### Part B: let Claude do errands (once per project; needs a computer once)

1. Install the Claude GitHub app on the project:
   <https://github.com/apps/claude>.
2. In Fletcher's Settings, under GitHub, tap **Add Claude** next to the
   project.
3. On a computer with Claude Code, run `claude setup-token`, sign in, and copy
   the token it prints. It lasts a year and uses your Claude subscription.
4. On GitHub, open the project, then Settings, then **Secrets and variables**,
   then **Actions**, then **New repository secret**. Name it
   `CLAUDE_CODE_OAUTH_TOKEN` and paste the token.

Shortcut for a computer: inside Claude Code, run `/install-github-app`. It does
steps 1, 3 and 4 for you.

Then just ask: *"Fletcher, have Claude add a dark mode to my-site."* A card
shows the errand, and **nothing is sent until you tap Send**, so nobody else in
the room (and no web page) can send errands for you. Fletcher tells you when
Claude starts and finishes, and what Claude said.

## Upgrading Fletcher (step 5)

Once Part B is done for **Fletcher's own repo**, you can just ask: *"Fletcher,
make your captions bigger."*

1. A card shows the request. Nothing is sent until you tap **Send**.
2. Claude Code makes the change. Fletcher turns it into a pull request for you
   to look at ("Review the change" in the 📦 Errands list).
3. The **Tests** workflow runs all of Fletcher's checks on it. He tells you if
   they pass or fail.
4. Only if they pass, he offers to install it. Tap **Install** on the card (or
   **Install upgrade** in the Errands list).
5. About a minute later he says it's live. Tap **Reload Fletcher**.

**To undo an upgrade:** open its pull request on GitHub (the "Review the
change" link) and tap **Revert**. GitHub makes an "undo" pull request. Merge
it, wait a minute, and reload Fletcher.

## Privacy

- Your API key is saved only on your phone, and it's sent only to Google.
- On Gemini's free tier, Google may use what you send to improve its products,
  and people at Google may review it. That includes camera pictures. While
  Fletcher is awake he hears everything around you, family included, so let
  people know.
- Satchel notes are saved only on your phone. They're sent to Google each time
  he wakes up, so he knows them during the conversation.
- Voices: only a voiceprint (192 numbers per person) is saved, on your phone.
  Recordings aren't kept, and voice checks run on the phone, so no audio goes
  anywhere for them.
- Your GitHub token is saved only on your phone and sent only to GitHub. The
  errands list is saved on your phone too.
- Talks: the captions of your talks are saved on your phone for a year. Each
  talk goes to Google (with your key) to be summed up, and when a search
  can't find your words, the short summaries go to Google to find the right
  talk.
- Location is off until you turn it on, and he only checks when you ask.
  Your rounded position (about 100 m) goes to OpenStreetMap for the place
  name. Only a rough position (about 10 km) is kept on your phone, so he
  knows when the sun rises and sets. Turning Location off deletes it.
- Links you ask about and math problems go to Google (with your key).
- Notifications: your mail helper (on your own Cloudflare account) keeps your
  phone's notification address and the timers and reminders that haven't
  gone off yet. Your key and your conversations never go to it.
- Nothing else is saved, apart from captions on the screen, which go away
  when you reload.

## Hosting (free)

The app is the `app/` folder: plain HTML, CSS and JavaScript, with no build
step. Any static host works. Two free options:

- **Cloudflare Pages** (keeps this repo private): in the Cloudflare dashboard go
  to Workers & Pages, choose Create, then Pages, then Connect to Git, and pick
  this repo. Leave the build command empty and set the build output directory
  to `app`. Every push redeploys, and every branch gets its own preview link.
- **GitHub Pages** (the repo must be public on a free GitHub plan): this repo
  already has the workflow (`.github/workflows/pages.yml`). Turn it on once in
  the repo's Settings, then Pages, by setting Source to **GitHub Actions**.
  Every push to `main` then redeploys to
  `https://theagentredstone-cell.github.io/Flecture-Vidk-anymore-/`.

The site needs HTTPS for the microphone to work. Both options provide it.

## Credits

- Voice ID model: ERes2Net (English, VoxCeleb) from the
  [3D-Speaker](https://github.com/modelscope/3D-Speaker) project, Apache 2.0.
  ONNX export from sherpa-onnx. Details in `app/models/README.md`.
- [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) 1.31.1, MIT,
  in `app/vendor/`.
- Test audio: short clips from [LibriSpeech](https://www.openslr.org/12),
  CC BY 4.0. Details in `dev/fixtures/voices/README.md`.

## For developers

```
app/                     the web app (this is what gets hosted)
  index.html, css/, icons/
  js/app.js              screen, buttons, settings sheet
  js/session.js          one conversation: mic, speaker, connection, reconnects
  js/brain/gemini-live.js  Gemini Live WebSocket protocol
  js/brain/models.js     finds the newest live model the key can use
  js/audio/              mic capture (16 kHz PCM) and voice playback (24 kHz)
  js/vision.js           camera / screen share, preview, 1-per-second JPEG snapshots
  js/tools.js            his tools: Google Search, the satchel, timers, places,
                         web pages, math, GitHub, voices
  js/satchel.js          satchel notes (localStorage)
  js/journal.js          recent talks: captions, summaries, what he's told next time
  js/archive.js          a year of talks (IndexedDB) and searching them
  js/quota.js            free-limit heads-ups: today's use, limits Google reported
  js/wakeword.js         "Hey Fletcher": learns the phrase, listens while he sleeps
  js/backup.js           backups to a file or a private GitHub repo, and restoring
  js/attach.js           sharing pictures, screenshots and files (the + button)
  js/jobs.js             bigger jobs done in the background, and their reports
  js/weather.js          real weather (Open-Meteo): what he knows, shows and wears
  js/gaze.js, js/face/   "He looks at you": front camera + BlazeFace, on the phone
  js/point.js            point_at: Google finds the thing, rings drawn on a frozen picture
  js/workshop.js         the Workshop: apps Google writes, saved here, run walled off
  js/people.js           address book + the links that open Messages, Phone, FaceTime, Mail
  js/watch.js            watch mode: notices changes, asks Google, raises the alarm
  js/bugs.js             catches his own bugs and writes fix-it reports (nothing personal)
  js/messages.js         he messages you first: the morning note and errand pings
  js/lipsync.js          mouth shapes from how his voice's energy is spread over pitches
  js/textmodel.js        Google's text models, for summaries, web pages and math
  js/places.js           location (Settings > Location) and Apple Maps links
  js/push.js, sw.js      notifications while closed, with the mail helper
push/                    the mail helper: a free Cloudflare Worker (own README)
  js/voices/             voice ID: fbank features, the model worker, voiceprints
  models/, vendor/       the voice ID model and ONNX Runtime Web
  js/github/             GitHub client, the project/errand/upgrade watcher, and
                         the Claude Code workflow that "Add Claude" installs
.github/workflows/       pages.yml publishes the site, test.yml ("Tests") runs
                         npm test on pull requests, claude.yml runs Claude Code
  js/persona.js          Fletcher's personality and what he can do so far
  js/look.js             color themes and styles (the CSS is in css/app.css)
  js/timers.js           timers and reminders, the chime, calendar (.ics) links
  js/avatar.js           his short moods (happy, thinking, satchel, delivery...);
                         the poses and animations live in css/app.css
dev/
  serve.mjs              local web server (npm run dev)
  mock-live-server.mjs   fake Gemini Live server (npm run mock)
  test-e2e.mjs           end-to-end test in headless Chromium (npm test)
  test-push.mjs          tests for the mail helper
  test-wake.mjs          tests for "Hey Fletcher" with recorded speech (npm test runs all three)
  make-icons.mjs         renders the app icons from app/icons/icon.svg
  stamp-version.mjs      tags every file with the version when publishing
```

```
npm install
npm test          # all checks must pass
npm run dev       # http://localhost:8080
npm run mock      # then open http://localhost:8080/?ws=ws://localhost:8787
```

The `?ws=` override only works when the page is served from `localhost`, so a
link can never send your key anywhere but Google.
