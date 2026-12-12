// The GitHub Actions workflow that lets Claude Code do errands in a repo.
// Fletcher can add it to a repo from Settings; this repo has a copy at
// .github/workflows/claude.yml (the tests check they match).
//
// It runs Claude Code when a new issue or a comment mentions @claude, using
// the CLAUDE_CODE_OAUTH_TOKEN secret from `claude setup-token` (your Claude
// subscription). The last step posts a short comment when Claude is done, so
// Fletcher (and the GitHub app) can tell the errand finished.

export const CLAUDE_WORKFLOW_PATH = '.github/workflows/claude.yml';

export const CLAUDE_WORKFLOW = `# Lets Claude Code do errands: open an issue or comment with @claude.
# Needs the CLAUDE_CODE_OAUTH_TOKEN secret (from \`claude setup-token\`) and the
# Claude GitHub app (https://github.com/apps/claude) installed on this repo.
name: Claude Code

on:
  issues:
    types: [opened]
  issue_comment:
    types: [created]
  pull_request_review_comment:
    types: [created]

jobs:
  claude:
    if: >-
      (github.event_name == 'issues' && contains(github.event.issue.body, '@claude')) ||
      (github.event_name != 'issues' && contains(github.event.comment.body, '@claude'))
    runs-on: ubuntu-latest
    permissions:
      contents: write
      pull-requests: write
      issues: write
      id-token: write
      actions: read
    steps:
      - uses: actions/checkout@v6
        with:
          fetch-depth: 1
      - uses: anthropics/claude-code-action@v1
        with:
          claude_code_oauth_token: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
      - name: Tell Fletcher the errand is done
        if: always() && github.event.issue.number
        env:
          GH_TOKEN: \${{ github.token }}
          RESULT: \${{ job.status }}
        run: >-
          gh issue comment "\${{ github.event.issue.number }}"
          --repo "\${{ github.repository }}"
          --body "Fletcher errand update: Claude's run finished with result: \${RESULT}."
`;
