// Watches your GitHub projects while Fletcher is open: new or closed pull
// requests, and the errands he sent to Claude Code. Errands are GitHub issues
// that mention @claude; the Claude Code action posts and updates one comment
// as it works, and our workflow adds a "Fletcher errand update" comment at
// the end.
//
// Upgrades (step 5) are errands on Fletcher's own repo. When Claude finishes
// one, the watcher opens a pull request, follows the "Tests" workflow on it,
// and after it's installed (merged) waits for "Deploy Fletcher" to publish it.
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
  constructor({ getToken, getSelfRepo, log }) {
    super();
    this.getToken = getToken;
    this.getSelfRepo = getSelfRepo || (() => '');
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

  async sendErrand(repo, task, { kind = 'errand' } = {}) {
    const gh = this.client();
    const upgrade = kind === 'upgrade';
    const title = upgrade ? `Fletcher upgrade: ${shortTitle(task)}` : shortTitle(task);
    const issue = await gh.createIssue(repo, title, upgrade ? upgradeBrief(task) : `@claude ${task}\n\n_Sent by Fletcher._`);
    const errand = {
      id: `${repo}#${issue.number}`,
      kind,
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

  // The repo Fletcher himself lives in, if it's one this token can see.
  selfRepo() {
    const want = String(this.getSelfRepo() || '').toLowerCase();
    if (!want) return null;
    return this.repos.find((r) => r.full_name.toLowerCase() === want) || null;
  }

  upgrades() {
    return this.errands().filter((e) => e.kind === 'upgrade');
  }

  // Merges an upgrade's pull request. The caller must have asked first.
  async installUpgrade(errand) {
    if (errand.tests !== 'passed') throw new Error("The tests haven't passed for this upgrade.");
    const res = await this.client().merge(errand.repo, errand.prNumber);
    this.updateErrand(errand.id, { merged: true, mergeSha: res?.sha || '', installedAt: Date.now() });
    this.log(`upgrade installed: ${errand.id}`);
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
        private: !!r.private,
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
    try {
      await this.client().putFile(repo, CLAUDE_WORKFLOW_PATH, yaml, 'Let Claude Code do errands (added by Fletcher)');
    } catch (e) {
      // 422: a claude.yml is already there, so it's ready anyway.
      if (e.status !== 422) throw e;
      this.log(`${repo} already has ${CLAUDE_WORKFLOW_PATH}`);
    }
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
        // Upgrade pull requests get their own, clearer news.
        const ours = new Set(this.errands().filter((e) => e.repo === repo.full_name && e.prNumber).map((e) => e.prNumber));
        if (before) {
          for (const p of pulls) {
            if (!before.includes(p.number) && !ours.has(p.number)) events.push(`New pull request in ${repo.name}: "${p.title}" by ${p.author}.`);
          }
          for (const n of before) {
            if (!now.includes(n) && !ours.has(n)) events.push(`Pull request #${n} in ${repo.name} was merged or closed.`);
          }
        }
        seen[repo.full_name] = now;
      }
      saveSeen(seen);

      for (const errand of this.errands()) {
        const upgradeOpen = errand.kind === 'upgrade' && !errand.deployed && !errand.closed && Date.now() - errand.sentAt < 3 * 86400000;
        if (['done', 'failed'].includes(errand.status) && Date.now() - errand.updatedAt > 86400000 && !upgradeOpen) continue;
        const status = readErrandStatus(await gh.comments(errand.repo, errand.number), errand);
        if (status.status !== errand.status || status.summary !== errand.summary) {
          this.updateErrand(errand.id, { ...status, updatedAt: Date.now() });
          if (status.status !== errand.status) {
            const noun = errand.kind === 'upgrade' ? 'upgrade' : 'errand';
            const what = `"${quoteTitle(errand.task)}" in ${errand.repo.split('/')[1]}`;
            if (status.status === 'working') events.push(`Claude started the ${noun} ${what}.`);
            // Upgrades get their own "finished" news once the pull request is open.
            if (status.status === 'done' && noun === 'errand') events.push(`Claude finished the errand ${what}.${status.prUrl ? ' A pull request is ready to open.' : ''}`);
            if (status.status === 'failed') events.push(`Claude's ${noun} ${what} hit a problem.`);
            if (status.status === 'stuck') events.push(`Claude hasn't picked up the ${noun} ${what}. The Claude action may not be set up in that repo.`);
          }
        }
        if (errand.kind === 'upgrade') {
          const current = this.errands().find((e) => e.id === errand.id);
          if (current) await this.#advanceUpgrade(gh, current, events);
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

  // Moves an upgrade along: open the pull request, follow its tests, and
  // after it's installed, wait for the site to publish it.
  async #advanceUpgrade(gh, e, events) {
    const what = `"${quoteTitle(e.task)}"`;
    if (e.status === 'done' && !e.prNumber) {
      const branch = branchFromCompare(e.prUrl);
      if (!branch) return;
      let pr;
      try {
        pr = await gh.createPull(e.repo, {
          title: `Fletcher upgrade: ${shortTitle(e.task)}`,
          head: branch.head,
          base: branch.base,
          body: `${e.summary || 'Upgrade made by Claude Code.'}\n\nRequested through Fletcher. Closes #${e.number}.`,
        });
      } catch (err) {
        if (err.status !== 422) throw err; // 422: it already exists
        pr = (await gh.pullsByHead(e.repo, e.repo.split('/')[0], branch.head))[0];
        if (!pr) throw err;
      }
      this.updateErrand(e.id, { prNumber: pr.number, reviewUrl: pr.html_url, tests: 'waiting' });
      events.push(`Claude finished the upgrade ${what}. I opened it for review, and the tests are starting.`);
      return;
    }
    if (!e.prNumber || e.deployed || e.closed) return;
    const pr = await gh.pull(e.repo, e.prNumber);
    if (!pr.merged) {
      if (pr.state === 'closed') {
        this.updateErrand(e.id, { closed: true });
        events.push(`The upgrade ${what} was closed without installing it.`);
        return;
      }
      const tests = runState(await gh.runsFor(e.repo, pr.head.sha), 'Tests');
      if (tests !== e.tests) {
        this.updateErrand(e.id, { tests });
        if (tests === 'passed') events.push(`Tests passed for the upgrade ${what}. It's ready to install.`);
        if (tests === 'failed') events.push(`Tests failed for the upgrade ${what}. Better not install it; Claude can try again.`);
      }
      return;
    }
    const mergeSha = pr.merge_commit_sha || e.mergeSha;
    if (!e.merged || e.mergeSha !== mergeSha) this.updateErrand(e.id, { merged: true, mergeSha });
    const deploy = runState(await gh.runsFor(e.repo, mergeSha), 'Deploy Fletcher');
    if (deploy === 'passed') {
      this.updateErrand(e.id, { deployed: true });
      events.push(`The upgrade ${what} is live. Reload Fletcher to use it.`);
    } else if (deploy === 'failed' && !e.deployFailed) {
      this.updateErrand(e.id, { deployFailed: true });
      events.push(`The upgrade ${what} was installed, but publishing it failed. Check the Actions tab on GitHub.`);
    }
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
  // Drop Claude's status line ("Claude finished ... View job • Create PR"); the
  // rest is what Claude actually said.
  const said = cleanMarkdown(body).replace(/^Claude (Code )?(finished|is working|encountered)[^\n]*\n*/i, '');
  return { status, summary: said.slice(0, 1500), prUrl };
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

// What Claude is asked to do for an upgrade to Fletcher himself.
export function upgradeBrief(request) {
  return `@claude Fletcher upgrade request: ${request}

This is an upgrade to Fletcher himself, asked for out loud by his owner. Please:
- Follow CLAUDE.md.
- Keep the change small and focused on this request.
- Keep \`npm test\` passing, and add checks for the change in dev/test-e2e.mjs.
- Never remove the on-screen tap needed to send errands or install upgrades.
- When you're done, explain the change in plain words for someone who isn't a programmer.

_Sent by Fletcher._`;
}

// "https://github.com/o/r/compare/main...claude/issue-3?quick_pull=1"
//   -> { base: 'main', head: 'claude/issue-3' }
export function branchFromCompare(url) {
  const m = String(url || '').match(/\/compare\/([^.?#]+)\.\.\.([^?#]+)/);
  return m ? { base: decodeURIComponent(m[1]), head: decodeURIComponent(m[2]) } : null;
}

// 'waiting' | 'running' | 'passed' | 'failed' for the newest run of a workflow.
export function runState(runs, name) {
  const run = (runs || []).filter((r) => r.name === name).sort((a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0))[0];
  if (!run) return 'waiting';
  if (run.status !== 'completed') return 'running';
  return run.conclusion === 'success' ? 'passed' : 'failed';
}

// "theagentredstone-cell.github.io/Flecture-Vidk-anymore-/" -> owner/repo
export function selfRepoFromLocation(loc) {
  const m = String(loc?.hostname || '').match(/^([a-z0-9-]+)\.github\.io$/i);
  const seg = String(loc?.pathname || '').split('/').filter(Boolean)[0];
  return m && seg ? `${m[1]}/${seg}` : '';
}

// A short title for inside quotes, without a final period ("Add dark mode").
function quoteTitle(task) {
  return shortTitle(task).replace(/[.!?]+$/, '');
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
