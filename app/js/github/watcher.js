// Watches your GitHub projects while Fletcher is open: new or closed pull
// requests, and the errands he sent to Claude Code. Errands are GitHub issues
// that mention @claude; the Claude Code action posts and updates one comment
// as it works, and our workflow adds a "Fletcher errand update" comment at
// the end.
//
// Events: 'update' {events: [text, ...]} when something changed,
//         'change' (errands or pull requests changed; redraw lists)

import { GitHub } from './api.js';
import { CLAUDE_WORKFLOW_PATH } from './claude-workflow.js';

const ERRANDS_KEY = 'fletcher.errands.v1';
const SEEN_KEY = 'fletcher.github.seen.v1';
const REPO_CACHE_MS = 10 * 60 * 1000;
const MAX_REPOS = 12; // most recently changed repos to watch
const ACTIVE_DAYS = 30;
const STUCK_AFTER_MS = 4 * 60 * 1000;

export class GitHubWatcher extends EventTarget {
  constructor({ getToken, log }) {
    super();
    this.getToken = getToken;
    this.log = log || (() => {});
    this.repos = []; // [{ full_name, name, pushed_at, description, claudeReady }]
    this.reposAt = 0;
    this.pulls = {}; // repo -> [{ number, title, author, url, updated, draft }]
    this.events = []; // recent update texts, newest last
    this.unread = []; // updates Fletcher hasn't told you about yet
    this.lastPoll = 0;
    this.polling = null;
    this.timer = null;
    this.error = '';
  }

  // Forget cached repos and pull requests (e.g. after the token changes).
  reset() {
    this.repos = [];
    this.reposAt = 0;
    this.pulls = {};
    this.error = '';
    this.dispatchEvent(new Event('change'));
  }

  get connected() {
    return !!this.getToken();
  }

  client() {
    const token = this.getToken();
    return token ? new GitHub(token) : null;
  }

  start(intervalMs = 60000) {
    this.stop();
    this.timer = setInterval(() => this.poll().catch(() => {}), intervalMs);
    this.poll().catch(() => {});
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  // ---------- errands ----------

  errands() {
    try {
      return JSON.parse(localStorage.getItem(ERRANDS_KEY) || '[]');
    } catch {
      return [];
    }
  }

  saveErrands(list) {
    localStorage.setItem(ERRANDS_KEY, JSON.stringify(list.slice(-30)));
    this.dispatchEvent(new Event('change'));
  }

  async sendErrand(repo, task) {
    const gh = this.client();
    const title = shortTitle(task);
    const issue = await gh.createIssue(repo, title, `@claude ${task}\n\n_Sent by Fletcher._`);
    const errand = {
      id: `${repo}#${issue.number}`,
      repo,
      number: issue.number,
      url: issue.html_url,
      task,
      status: 'waiting',
      summary: '',
      prUrl: '',
      sentAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.saveErrands([...this.errands(), errand]);
    this.log(`errand sent: ${errand.id}`);
    return errand;
  }

  async replyToErrand(errand, message) {
    const gh = this.client();
    await gh.comment(errand.repo, errand.number, `@claude ${message}`);
    this.updateErrand(errand.id, { status: 'waiting', sentAt: Date.now(), updatedAt: Date.now() });
  }

  updateErrand(id, patch) {
    this.saveErrands(this.errands().map((e) => (e.id === id ? { ...e, ...patch } : e)));
  }

  // Finds an errand from words like "the dark mode one" or "my-site#12".
  findErrand(words) {
    const list = this.errands();
    if (!list.length) return null;
    const q = String(words || '').toLowerCase().trim();
    if (!q) return list[list.length - 1];
    const exact = list.find((e) => e.id.toLowerCase() === q || String(e.number) === q.replace('#', ''));
    if (exact) return exact;
    const scored = list
      .map((e) => {
        const text = `${e.repo} ${e.task}`.toLowerCase();
        const ws = q.split(/\W+/).filter((w) => w.length > 2);
        return { e, score: ws.filter((w) => text.includes(w)).length };
      })
      .sort((a, b) => b.score - a.score);
    return scored[0].score ? scored[0].e : list[list.length - 1];
  }

  // ---------- repos ----------

  async loadRepos(force = false) {
    const gh = this.client();
    if (!gh) return [];
    if (!force && this.repos.length && Date.now() - this.reposAt < REPO_CACHE_MS) return this.repos;
    const list = await gh.repos();
    const cutoff = Date.now() - ACTIVE_DAYS * 86400000;
    const recent = list
      .filter((r) => !r.archived)
      .sort((a, b) => Date.parse(b.pushed_at) - Date.parse(a.pushed_at))
      .slice(0, MAX_REPOS);
    this.repos = await Promise.all(recent.map(async (r) => {
      let claudeReady = false;
      try {
        claudeReady = (await gh.workflowFiles(r.full_name)).some((n) => /claude/i.test(n));
      } catch { /* no access to contents */ }
      return {
        full_name: r.full_name,
        name: r.name,
        description: r.description || '',
        pushed_at: r.pushed_at,
        active: Date.parse(r.pushed_at) > cutoff,
        claudeReady,
      };
    }));
    this.reposAt = Date.now();
    this.dispatchEvent(new Event('change'));
    return this.repos;
  }

  findRepo(words) {
    const q = String(words || '').toLowerCase().trim();
    if (!q) return null;
    const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    return this.repos.find((r) => r.full_name.toLowerCase() === q)
      || this.repos.find((r) => r.name.toLowerCase() === q)
      || this.repos.find((r) => norm(r.name) === norm(q))
      || this.repos.find((r) => norm(r.name).includes(norm(q)) || norm(q).includes(norm(r.name)))
      || null;
  }

  async addClaudeWorkflow(repo, yaml) {
    await this.client().putFile(repo, CLAUDE_WORKFLOW_PATH, yaml, 'Let Claude Code do errands (added by Fletcher)');
    this.repos = this.repos.map((r) => (r.full_name === repo ? { ...r, claudeReady: true } : r));
    this.dispatchEvent(new Event('change'));
  }

  // ---------- polling ----------

  // Checks pull requests and errands once. Safe to call often; overlapping
  // calls share one run.
  poll() {
    if (!this.connected) return Promise.resolve();
    if (!this.polling) {
      this.polling = this.#pollOnce().finally(() => { this.polling = null; });
    }
    return this.polling;
  }

  async #pollOnce() {
    const gh = this.client();
    const events = [];
    try {
      await this.loadRepos();
      const seen = loadSeen();
      for (const repo of this.repos.filter((r) => r.active)) {
        const pulls = (await gh.openPulls(repo.full_name)).map((p) => ({
          number: p.number,
          title: p.title,
          author: p.user?.login || 'someone',
          url: p.html_url,
          updated: p.updated_at,
          draft: !!p.draft,
        }));
        this.pulls[repo.full_name] = pulls;
        const before = seen[repo.full_name];
        const now = pulls.map((p) => p.number);
        if (before) {
          for (const p of pulls) {
            if (!before.includes(p.number)) events.push(`New pull request in ${repo.name}: "${p.title}" by ${p.author}.`);
          }
          for (const n of before) {
            if (!now.includes(n)) events.push(`Pull request #${n} in ${repo.name} was merged or closed.`);
          }
        }
        seen[repo.full_name] = now;
      }
      saveSeen(seen);

      for (const errand of this.errands()) {
        if (['done', 'failed'].includes(errand.status) && Date.now() - errand.updatedAt > 86400000) continue;
        const status = readErrandStatus(await gh.comments(errand.repo, errand.number), errand);
        if (status.status !== errand.status || status.summary !== errand.summary) {
          this.updateErrand(errand.id, { ...status, updatedAt: Date.now() });
          if (status.status !== errand.status) {
            const what = `"${shortTitle(errand.task)}" in ${errand.repo.split('/')[1]}`;
            if (status.status === 'working') events.push(`Claude started the errand ${what}.`);
            if (status.status === 'done') events.push(`Claude finished the errand ${what}.${status.prUrl ? ' A pull request is ready to open.' : ''}`);
            if (status.status === 'failed') events.push(`Claude's errand ${what} hit a problem.`);
            if (status.status === 'stuck') events.push(`Claude hasn't picked up the errand ${what}. The Claude action may not be set up in that repo.`);
          }
        }
      }
      this.error = '';
    } catch (e) {
      this.error = e.message;
      this.log(`GitHub check failed: ${e.message}`);
    }
    this.lastPoll = Date.now();
    if (events.length) {
      this.events.push(...events);
      this.events = this.events.slice(-20);
      this.unread.push(...events);
      for (const e of events) this.log(`GitHub: ${e}`);
      this.dispatchEvent(new CustomEvent('update', { detail: { events } }));
    }
    this.dispatchEvent(new Event('change'));
  }

  takeUnread() {
    const u = this.unread;
    this.unread = [];
    return u;
  }
}

// Works out an errand's status from the issue's comments.
export function readErrandStatus(comments, errand) {
  const since = errand.sentAt || 0;
  const recent = comments.filter((c) => Date.parse(c.updated_at || c.created_at) >= since - 5000);
  const claude = [...recent].reverse().find((c) => /^claude(\[bot\])?$/i.test(c.user?.login || '')
    || /Claude (Code )?(is working|finished|encountered)/i.test(c.body || ''));
  const done = [...recent].reverse().find((c) => /^Fletcher errand update:/.test(c.body || ''));
  const body = claude?.body || '';
  const prUrl = (body.match(/\((https:\/\/github\.com\/[^)\s]+\/compare\/[^)\s]+)\)/) || [])[1] || errand.prUrl || '';

  let status = 'waiting';
  if (claude) status = 'working';
  if (/Claude (Code )?finished/i.test(body)) status = 'done';
  if (/Claude (Code )?encountered an error/i.test(body)) status = 'failed';
  if (done) {
    if (/result: success/.test(done.body)) status = 'done';
    else if (/result: (failure|cancelled)/.test(done.body)) status = 'failed';
  }
  if (status === 'waiting' && Date.now() - since > STUCK_AFTER_MS) status = 'stuck';
  return { status, summary: cleanMarkdown(body).slice(0, 1500), prUrl };
}

// Turns a GitHub comment into plain text he can summarize out loud.
export function cleanMarkdown(md) {
  return String(md || '')
    .replace(/<[^>]+>/g, ' ') // html (spinner images etc.)
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/!\[[^\]]*]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
    .replace(/^\s*[-*] \[x]\s*/gim, '- done: ')
    .replace(/^\s*[-*] \[ ]\s*/gim, '- to do: ')
    .replace(/[*_`#>]+/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function shortTitle(task) {
  const t = String(task || '').replace(/\s+/g, ' ').trim();
  return t.length > 70 ? `${t.slice(0, 67)}...` : t || 'Errand from Fletcher';
}

function loadSeen() {
  try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}'); } catch { return {}; }
}

function saveSeen(seen) {
  localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
}
