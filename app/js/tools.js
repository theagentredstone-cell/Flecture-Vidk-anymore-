// Tools Fletcher can use during a conversation. Google Search runs on
// Google's side; everything else runs here on the phone.
//
// runTool(name, args, ctx) returns { response, notice? }:
//   response goes back to the voice brain; notice is shown on screen.
// ctx: { github (GitHubWatcher), confirm(card) (shows a Send/Cancel card and
//        resolves to the possibly edited text, or null if cancelled),
//        note(text) (tells Fletcher something later) }

import { addNote, forgetMatching, loadNotes } from './satchel.js';
import { cleanMarkdown, shortTitle } from './github/watcher.js';

const SATCHEL_TOOLS = [
  {
    name: 'remember',
    description:
      'Put a note in your satchel so you remember it in future conversations. Use it when they ask you to remember something, or share a lasting fact that will help later (their name, likes, important dates, ongoing projects). One short fact per note, written so it makes sense on its own later.',
    parameters: {
      type: 'OBJECT',
      properties: {
        note: {
          type: 'STRING',
          description: 'The fact, for example "Their name is Sam." or "Science project is due Friday, December 18, 2026."',
        },
      },
      required: ['note'],
    },
  },
  {
    name: 'forget',
    description: 'Take notes out of your satchel when they ask you to forget something or a note is out of date.',
    parameters: {
      type: 'OBJECT',
      properties: {
        about: { type: 'STRING', description: 'Words from the note or notes to remove.' },
      },
      required: ['about'],
    },
  },
];

const GITHUB_TOOLS = [
  {
    name: 'github_overview',
    description:
      "See their GitHub projects: which ones are set up for Claude errands, open pull requests (including ones made by Claude Code), the errands you've sent and their status, and recent updates.",
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'read_pull_request',
    description: 'Read a pull request: its title, who made it, what the author (often a Claude Code agent) wrote about it, and the latest comments.',
    parameters: {
      type: 'OBJECT',
      properties: {
        project: { type: 'STRING', description: 'The project (repo) name.' },
        number: { type: 'INTEGER', description: 'The pull request number.' },
      },
      required: ['project', 'number'],
    },
  },
  {
    name: 'send_errand',
    description:
      'Send Claude Code an errand in one of their projects. A card appears on their screen and nothing is sent until they tap Send. Write the task the way you would brief a developer: what to change and why.',
    parameters: {
      type: 'OBJECT',
      properties: {
        project: { type: 'STRING', description: 'The project (repo) name.' },
        task: { type: 'STRING', description: 'What Claude should do, in plain words.' },
      },
      required: ['project', 'task'],
    },
  },
  {
    name: 'check_errands',
    description: 'Check on errands sent to Claude Code: whether each is waiting, working, done, or stuck, and what Claude said.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'reply_to_errand',
    description: "Send Claude a follow-up on an errand (answer its question, or ask for changes). Like send_errand, they must tap Send on their screen.",
    parameters: {
      type: 'OBJECT',
      properties: {
        errand: { type: 'STRING', description: 'Which errand: words from its task or its project name.' },
        message: { type: 'STRING', description: 'What to tell Claude.' },
      },
      required: ['errand', 'message'],
    },
  },
];

// The `tools` list for the voice brain's setup.
export function buildTools({ search, github = true }) {
  const declarations = [...SATCHEL_TOOLS, ...(github ? GITHUB_TOOLS : [])];
  const tools = [{ functionDeclarations: declarations }];
  if (search) tools.push({ googleSearch: {} });
  return tools;
}

export async function runTool(name, args = {}, ctx = {}) {
  switch (name) {
    case 'remember': return remember(args);
    case 'forget': return forget(args);
    case 'github_overview': return withGitHub(ctx, () => overview(ctx.github));
    case 'read_pull_request': return withGitHub(ctx, () => readPull(ctx.github, args));
    case 'send_errand': return withGitHub(ctx, () => sendErrand(ctx, args));
    case 'check_errands': return withGitHub(ctx, () => checkErrands(ctx.github));
    case 'reply_to_errand': return withGitHub(ctx, () => replyToErrand(ctx, args));
    default: return { response: { error: `There's no tool called ${name}.` } };
  }
}

// ---------- satchel ----------

function remember(args) {
  const { note, added } = addNote(args.note);
  if (!note) return { response: { error: 'The note was empty.' } };
  return {
    response: { result: added ? 'saved' : 'already in the satchel' },
    notice: added ? `Saved to satchel: ${note.text}` : null,
  };
}

function forget(args) {
  const removed = forgetMatching(args.about);
  if (!removed.length) {
    return { response: { result: 'nothing matched', notes_in_satchel: loadNotes().map((n) => n.text) } };
  }
  return {
    response: { result: 'removed', removed: removed.map((n) => n.text) },
    notice: `Took out of satchel: ${removed.map((n) => n.text).join(' / ')}`,
  };
}

// ---------- GitHub ----------

async function withGitHub(ctx, fn) {
  if (!ctx.github?.connected) {
    return {
      response: {
        error: 'GitHub is not connected. They need to add a GitHub token in Settings first (the README explains how).',
      },
    };
  }
  try {
    return await fn();
  } catch (e) {
    return { response: { error: e.message } };
  }
}

async function overview(github) {
  await github.poll();
  return {
    response: {
      projects: github.repos.map((r) => ({
        project: r.name,
        description: r.description,
        ready_for_claude_errands: r.claudeReady,
        open_pull_requests: (github.pulls[r.full_name] || []).map((p) => ({
          number: p.number, title: p.title, by: p.author, draft: p.draft,
        })),
      })),
      errands: github.errands().slice(-8).map(errandBrief),
      recent_updates: github.events.slice(-5),
      problem: github.error || undefined,
    },
  };
}

async function readPull(github, args) {
  await github.loadRepos();
  const repo = github.findRepo(args.project);
  if (!repo) return { response: { error: `No project called "${args.project}".`, projects: github.repos.map((r) => r.name) } };
  const gh = github.client();
  const pr = await gh.pull(repo.full_name, args.number);
  const comments = (await gh.comments(repo.full_name, args.number)).slice(-3);
  return {
    response: {
      title: pr.title,
      by: pr.user?.login,
      state: pr.merged ? 'merged' : pr.state,
      draft: !!pr.draft,
      description: cleanMarkdown(pr.body).slice(0, 2500) || '(no description)',
      latest_comments: comments.map((c) => ({ by: c.user?.login, text: cleanMarkdown(c.body).slice(0, 600) })),
    },
  };
}

async function sendErrand(ctx, args) {
  const github = ctx.github;
  await github.loadRepos();
  const repo = github.findRepo(args.project);
  if (!repo) {
    return { response: { error: `No project called "${args.project}".`, projects: github.repos.map((r) => r.name) } };
  }
  if (!repo.claudeReady) {
    return {
      response: {
        error: `${repo.name} isn't set up for Claude errands yet. In Settings, under GitHub, they can tap "Add Claude" for it; it also needs the one-time Claude token (see the README).`,
      },
    };
  }
  const task = String(args.task || '').trim();
  if (!task) return { response: { error: 'The task was empty.' } };

  // Don't wait for the tap here: Fletcher can keep talking while the card is up.
  ctx.confirm({ kind: 'errand', title: 'Send this errand to Claude?', repo: repo.full_name, text: task }).then(async (edited) => {
    if (edited === null) {
      ctx.note('(They cancelled the errand. Nothing was sent.)');
      return;
    }
    try {
      const errand = await github.sendErrand(repo.full_name, edited);
      ctx.notice?.(`Errand sent to Claude: ${shortTitle(edited)} (${repo.name})`);
      ctx.note(`(Errand sent to Claude in ${repo.name}: "${shortTitle(edited)}". You'll get an update note when Claude starts and finishes.)`);
      return errand;
    } catch (e) {
      ctx.note(`(The errand could not be sent: ${e.message})`);
    }
  });
  return {
    response: {
      status: 'waiting for them to tap Send',
      note: 'A card with the errand is on their screen. Tell them to check it and tap Send. You will get a note when they do.',
    },
  };
}

async function checkErrands(github) {
  await github.poll();
  const list = github.errands().slice(-8);
  if (!list.length) return { response: { result: 'No errands yet.' } };
  return { response: { errands: list.map((e, i) => (i === list.length - 1 ? { ...errandBrief(e), claude_said: e.summary } : errandBrief(e))) } };
}

async function replyToErrand(ctx, args) {
  const github = ctx.github;
  const errand = github.findErrand(args.errand);
  if (!errand) return { response: { error: 'There are no errands to reply to yet.' } };
  const message = String(args.message || '').trim();
  if (!message) return { response: { error: 'The message was empty.' } };
  ctx.confirm({ kind: 'reply', title: 'Send this reply to Claude?', repo: errand.repo, text: message }).then(async (edited) => {
    if (edited === null) {
      ctx.note('(They cancelled the reply. Nothing was sent.)');
      return;
    }
    try {
      await github.replyToErrand(errand, edited);
      ctx.notice?.(`Reply sent to Claude (${errand.repo.split('/')[1]})`);
      ctx.note(`(Reply sent to Claude on the errand "${shortTitle(errand.task)}".)`);
    } catch (e) {
      ctx.note(`(The reply could not be sent: ${e.message})`);
    }
  });
  return {
    response: {
      status: 'waiting for them to tap Send',
      errand: errandBrief(errand),
      note: 'A card with the reply is on their screen. They need to tap Send.',
    },
  };
}

function errandBrief(e) {
  return {
    errand: e.id,
    project: e.repo.split('/')[1],
    task: shortTitle(e.task),
    status: e.status,
    pull_request_ready: !!e.prUrl,
  };
}
