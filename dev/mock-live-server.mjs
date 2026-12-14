// A fake Gemini Live server for testing Fletcher without Google or a phone.
// It speaks the same WebSocket protocol (setup -> setupComplete, realtimeInput
// in, serverContent out, goAway, session resumption) and answers with a tone
// instead of a voice.
//
// Run standalone: npm run mock   (listens on ws://localhost:8787)
// Then open:      http://localhost:8080/?ws=ws://localhost:8787

import { WebSocketServer } from 'ws';
import { fileURLToPath } from 'node:url';

const OUT_RATE = 24000;

export function startMock({ port = 8787 } = {}) {
  const wss = new WebSocketServer({ port });
  const conns = [];
  // proactive: 'ok' | 'alpha-only' (only the v1alpha API takes it) | 'never'
  // affective: 'ok' | 'alpha-only' | 'beta-only' | 'never' (hearing tone)
  const config = { affective: 'ok', rejectModels: new Set(), quotaModels: new Set(), badKeys: new Set(), rejectSearch: false, proactive: 'ok', replyEveryChunks: 40 };
  let callCounter = 0;
  let handleCounter = 0;

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, 'http://x');
    const conn = {
      ws,
      key: url.searchParams.get('key'),
      api: url.searchParams.get('api'),
      setup: null,
      counts: { audio: 0, video: 0, text: 0, audioStreamEnd: 0, toolResponse: 0 },
      order: [], // 'v' for a video frame, 't' for text, in arrival order
      toolResponses: [],
      waiters: new Map(), // tool call id -> resolve
      audioBytes: 0,
      texts: [],
      speaking: false,
      closed: false,
    };
    conns.push(conn);
    const send = (obj) => { if (ws.readyState === ws.OPEN) ws.send(Buffer.from(JSON.stringify(obj))); };
    conn.send = send;

    ws.on('close', () => { conn.closed = true; });
    ws.on('message', async (raw) => {
      const msg = JSON.parse(raw.toString());
      if (!conn.setup) {
        if (!msg.setup) {
          ws.close(1007, 'First message must be setup.');
          return;
        }
        conn.setup = msg.setup;
        if (msg.setup.proactivity && (config.proactive === 'never' || (config.proactive === 'alpha-only' && conn.api !== 'v1alpha'))) {
          ws.close(1007, 'Invalid JSON payload received. Unknown name "proactivity" at \'setup\': Cannot find field.');
          return;
        }
        if (msg.setup.generationConfig?.enableAffectiveDialog
          && (config.affective === 'never' || (config.affective === 'alpha-only' && conn.api !== 'v1alpha') || (config.affective === 'beta-only' && conn.api === 'v1alpha'))) {
          ws.close(1007, 'Invalid JSON payload received. Unknown name "enableAffectiveDialog" at \'setup.generation_config\': Cannot find field.');
          return;
        }
        if (config.rejectSearch && (msg.setup.tools || []).some((t) => t.googleSearch)) {
          ws.close(1008, 'Tool google_search is not supported for this model.');
          return;
        }
        if (config.badKeys.has(conn.key)) {
          ws.close(1008, 'API key not valid. Please pass a valid API key.');
          return;
        }
        const model = String(msg.setup.model || '').replace(/^models\//, '');
        if (config.quotaModels.has(model)) {
          // What Google sends when the free limit is used up (the reason is cut to 123 bytes).
          ws.close(1011, 'You exceeded your current quota, please check your plan and billing details. For more information on this error, head');
          return;
        }
        if (config.rejectModels.has(model)) {
          ws.close(1008, `models/${model} is not found for API version v1beta, or is not supported for bidiGenerateContent.`);
          return;
        }
        send({ setupComplete: {} });
        send({ sessionResumptionUpdate: { newHandle: `handle-${++handleCounter}`, resumable: true } });
        return;
      }
      const ri = msg.realtimeInput;
      if (ri?.audio) {
        conn.counts.audio++;
        conn.audioBytes += Buffer.from(ri.audio.data, 'base64').length;
        conn.audioMime = ri.audio.mimeType;
        if (conn.counts.audio % config.replyEveryChunks === 0 && !conn.speaking) {
          send({ serverContent: { inputTranscription: { text: 'testing one two' } } });
          speak(conn, 'Loud and clear.', 0.5);
        }
      }
      if (ri?.video) {
        conn.counts.video++;
        conn.videoMime = ri.video.mimeType;
        conn.lastVideo = ri.video.data;
        conn.order.push('v');
      }
      if (ri?.text) {
        conn.order.push('t');
        conn.counts.text++;
        conn.texts.push(ri.text);
        if (/^\((Camera|Screen)/.test(ri.text)) speak(conn, 'Ooh, nice.', 0.3);
        else speak(conn, 'Hey! Fletcher here.', 0.6);
      }
      if (ri?.audioStreamEnd) conn.counts.audioStreamEnd++;
      if (msg.toolResponse) {
        conn.counts.toolResponse++;
        for (const r of msg.toolResponse.functionResponses || []) {
          conn.toolResponses.push(r);
          conn.waiters.get(r.id)?.(r);
          conn.waiters.delete(r.id);
        }
      }
    });
  });

  const latest = () => [...conns].reverse().find((c) => !c.closed && c.setup);

  return {
    wss,
    conns,
    config,
    latest,
    // Long reply, so a test can interrupt it.
    speakLong(seconds = 4) { const c = latest(); if (c) speak(c, 'This is a very long story about deliveries.', seconds); },
    interrupt() {
      const c = latest();
      if (!c) return;
      c.speaking = false;
      c.send({ serverContent: { interrupted: true } });
    },
    goAway(seconds = 1) {
      const c = latest();
      if (!c) return;
      c.send({ goAway: { timeLeft: `${seconds}s` } });
      setTimeout(() => { if (!c.closed) c.ws.close(1000, 'session ended'); }, seconds * 1000);
    },
    // Pretends Gemini decided to call one of Fletcher's tools. Resolves with
    // the app's answer.
    callTool(name, args) {
      const c = latest();
      if (!c) return Promise.resolve(null);
      const id = `call-${++callCounter}`;
      const answer = new Promise((resolve) => c.waiters.set(id, resolve));
      c.send({ toolCall: { functionCalls: [{ id, name, args }] } });
      return answer;
    },
    // Fletcher says something specific (a transcript plus a tone).
    speakText(text, seconds = 0.4) { const c = latest(); if (c) speak(c, text, seconds); },
    // A reply that used Google Search, with its sources.
    speakWithSources() {
      const c = latest();
      if (!c) return;
      c.send({
        serverContent: {
          groundingMetadata: {
            webSearchQueries: ['weather today'],
            groundingChunks: [
              { web: { uri: 'https://weather.example.com/today', title: 'Example Weather' } },
              { web: { uri: 'https://news.example.org/story', domain: 'news.example.org' } },
            ],
          },
        },
      });
      speak(c, "It's sunny and 72 today.", 0.4);
    },
    // Pretends Gemini heard the person say something (a caption line).
    userSaid(text) {
      const c = latest();
      if (c) c.send({ serverContent: { inputTranscription: { text } } });
    },
    dropConnection() { const c = latest(); if (c) c.ws.terminate(); },
    close() { return new Promise((r) => wss.close(r)); },
  };
}

// Sends `seconds` of a soft tone as 100 ms audio chunks, a transcript, then
// turnComplete, roughly the way Gemini streams a spoken reply.
async function speak(conn, text, seconds) {
  conn.speaking = true;
  const chunkSamples = OUT_RATE / 10;
  const chunks = Math.round(seconds * 10);
  conn.send({ serverContent: { outputTranscription: { text } } });
  for (let i = 0; i < chunks; i++) {
    if (!conn.speaking || conn.closed) return;
    const pcm = new Int16Array(chunkSamples);
    // Like speech, the pitch moves around ("oh" low, "ah" middle, "ee"/"s"
    // high) with a short gap now and then, so his mouth has shapes to make.
    const freq = [330, 330, 1250, 1250, 3600, 3600, 0, 520][i % 8];
    for (let s = 0; s < chunkSamples; s++) {
      pcm[s] = freq ? Math.round(Math.sin((2 * Math.PI * freq * (i * chunkSamples + s)) / OUT_RATE) * 6000) : 0;
    }
    conn.send({
      serverContent: {
        modelTurn: { parts: [{ inlineData: { mimeType: `audio/pcm;rate=${OUT_RATE}`, data: Buffer.from(pcm.buffer).toString('base64') } }] },
      },
    });
    await new Promise((r) => setTimeout(r, 20)); // faster than real time, like Gemini
  }
  if (!conn.speaking) return;
  conn.send({ serverContent: { generationComplete: true } });
  conn.send({ serverContent: { turnComplete: true } });
  conn.speaking = false;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8787;
  startMock({ port });
  console.log(`Mock Gemini Live server on ws://localhost:${port}`);
}
