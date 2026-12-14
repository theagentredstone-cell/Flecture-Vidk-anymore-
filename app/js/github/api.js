// A small GitHub REST client for the browser, using the personal access token
// saved in Settings. GitHub allows these calls straight from a web page.

const API = 'https://api.github.com';

export class GitHubError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export class GitHub {
  constructor(token) {
    this.token = token;
  }

  async request(method, path, body) {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204) return null;
    let data = null;
    try { data = await res.json(); } catch { /* empty body */ }
    if (!res.ok) {
      const msg = data?.message || `GitHub said ${res.status}`;
      throw new GitHubError(explain(res.status, msg), res.status);
    }
    return data;
  }

  me() {
    return this.request('GET', '/user');
  }

  // Repos this token can reach, most recently changed first.
  repos() {
    return this.request('GET', '/user/repos?per_page=50&sort=pushed&affiliation=owner,collaborator');
  }

  openPulls(repo) {
    return this.request('GET', `/repos/${repo}/pulls?state=open&per_page=20`);
  }

  pull(repo, number) {
    return this.request('GET', `/repos/${repo}/pulls/${number}`);
  }

  issue(repo, number) {
    return this.request('GET', `/repos/${repo}/issues/${number}`);
  }

  // The most recent comments on an issue or pull request, oldest first.
  async comments(repo, number) {
    const all = await this.request('GET', `/repos/${repo}/issues/${number}/comments?per_page=100`);
    return all || [];
  }

  createIssue(repo, title, body) {
    return this.request('POST', `/repos/${repo}/issues`, { title, body });
  }

  comment(repo, number, body) {
    return this.request('POST', `/repos/${repo}/issues/${number}/comments`, { body });
  }

  createPull(repo, { title, head, base, body }) {
    return this.request('POST', `/repos/${repo}/pulls`, { title, head, base, body });
  }

  pullsByHead(repo, owner, branch) {
    return this.request('GET', `/repos/${repo}/pulls?state=all&head=${encodeURIComponent(`${owner}:${branch}`)}`);
  }

  // Squash-merges a pull request. Returns { merged, sha }.
  merge(repo, number) {
    return this.request('PUT', `/repos/${repo}/pulls/${number}/merge`, { merge_method: 'squash' });
  }

  // GitHub Actions runs for one commit.
  async runsFor(repo, sha) {
    const data = await this.request('GET', `/repos/${repo}/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=20`);
    return data?.workflow_runs || [];
  }

  // Whether the repo has a secret with this name: 'set' | 'missing' |
  // 'unknown' (the token isn't allowed to look at secrets; values are never readable).
  async secretStatus(repo, name) {
    try {
      await this.request('GET', `/repos/${repo}/actions/secrets/${name}`);
      return 'set';
    } catch (e) {
      if (e.status === 404) return 'missing';
      return 'unknown';
    }
  }

  // File names in .github/workflows ([] if there are none).
  async workflowFiles(repo) {
    try {
      const list = await this.request('GET', `/repos/${repo}/contents/.github/workflows`);
      return Array.isArray(list) ? list.map((f) => f.name) : [];
    } catch (e) {
      if (e.status === 404) return [];
      throw e;
    }
  }

  // Webhooks (errand pings go to Fletcher's mail helper; messages.js).
  hooks(repo) {
    return this.request('GET', `/repos/${repo}/hooks`);
  }

  createHook(repo, url, secret) {
    return this.request('POST', `/repos/${repo}/hooks`, {
      name: 'web', active: true, events: ['issue_comment'],
      config: { url, content_type: 'json', secret, insecure_ssl: '0' },
    });
  }

  deleteHook(repo, id) {
    return this.request('DELETE', `/repos/${repo}/hooks/${id}`);
  }

  // Creates a file on the repo's default branch.
  putFile(repo, path, text, message) {
    return this.request('PUT', `/repos/${repo}/contents/${path}`, {
      message,
      content: btoa(unescape(encodeURIComponent(text))),
    });
  }
}

function explain(status, msg) {
  if (status === 401) return 'GitHub rejected the token. Check it in Settings.';
  if (status === 403 && /rate limit/i.test(msg)) return "GitHub says we've asked too often. Try again in a bit.";
  if (status === 403 || status === 404) return `GitHub said no (${msg}). The token may not have access to that, or is missing a permission.`;
  return msg;
}
