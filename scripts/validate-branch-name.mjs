#!/usr/bin/env node
// Gate `branch-name`. A branch is `<type>/<issue-number>-<slug>` and, with --check-issue,
// its issue must be open. Shared by the local pre-push hook and the GitHub workflow.
//
// Usage:
//   validate-branch-name.mjs [--repo <path>] [--branch <name>] [--check-issue]
//   validate-branch-name.mjs --self-test
// Without --branch it reads GITHUB_REF_NAME, then the current branch.
//
// Exit 0: valid, exempt, or cut before enforcement started. Exit 1: anything else.
//
// This file has no imports outside Node, so `apply github-issues` can copy it into a
// repository as scripts/validate-branch-name.mjs.
//
// Ported from AgentsCommander scripts/validate-branch-name.mjs.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const TYPES = ['bug', 'chore', 'ci', 'docs', 'feat', 'feature', 'fix', 'refactor', 'style', 'test'];
const PATTERN = new RegExp(`^(${TYPES.join('|')})/([1-9]\\d*)-([a-z0-9]+(?:-[a-z0-9]+)*)$`);
const MAX_SLUG = 50;
const CUTOFF_SHA_PATH = '.github/branch-name-enforcement.cutoff.sha';
const API_TIMEOUT_MS = 10_000;
const SHA_RE = /^[0-9a-fA-F]{40}$/;
const EXEMPT = [
  /^main$/,
  /^release\//,
  /^hotfix\//,
  /^dependabot\//,
  /^revert\//,
  /^gh-readonly-queue\//,
];
const GIT_CANDIDATES =
  process.platform === 'win32'
    ? [
        String.raw`C:\Program Files\Git\cmd\git.exe`,
        String.raw`C:\Program Files (x86)\Git\cmd\git.exe`,
      ]
    : ['/usr/bin/git', '/usr/local/bin/git', '/opt/homebrew/bin/git'];

class Rejected extends Error {}

function printable(value) {
  return String(value).replace(/[\u0000-\u001f\u007f]/g, (c) =>
    String.raw`\x${c.codePointAt(0).toString(16).padStart(2, '0')}`);
}

/** Absolute path to git; never a PATH lookup. GATE_GIT_BIN overrides the fixed places. */
function resolveGit() {
  const override = (process.env.GATE_GIT_BIN ?? '').trim();
  const candidates = override ? [override] : GIT_CANDIDATES;
  for (const candidate of candidates) {
    try {
      if (path.isAbsolute(candidate)) {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      }
    } catch {
      // try the next fixed location
    }
  }
  throw new Rejected(
    `no executable git found at any of: ${candidates.join(', ')}. ` +
      'Set GATE_GIT_BIN to an absolute path to git.',
  );
}

function git(root, args) {
  const options = { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] };
  return execFileSync(resolveGit(), args, options).trim();
}

function gitOk(root, args) {
  try {
    git(root, args);
    return true;
  } catch {
    return false;
  }
}

export function isExempt(branch) {
  return EXEMPT.some((pattern) => pattern.test(branch));
}

/** Returns the issue number, or throws Rejected with the reason. */
export function parseBranch(branch) {
  const match = PATTERN.exec(branch);
  if (!match) {
    throw new Rejected(
      `Branch "${printable(branch)}" does not match the naming convention.\n` +
        '  Expected: <type>/<issue-number>-<slug>\n' +
        `    <type>   one of: ${TYPES.join(' | ')}\n` +
        '    <issue>  open GitHub issue number (no leading zeros)\n' +
        `    <slug>   lowercase-kebab-case, [a-z0-9]+(-[a-z0-9]+)*, at most ${MAX_SLUG} chars\n` +
        '  Example:  feature/63-branch-name-enforcement',
    );
  }
  const slug = match[3];
  if (slug.length > MAX_SLUG) {
    throw new Rejected(`Slug is ${slug.length} chars (max ${MAX_SLUG}). Shorten it.`);
  }
  return Number(match[2]);
}

function currentBranch(root) {
  if (process.env.GITHUB_REF_NAME) return process.env.GITHUB_REF_NAME;
  try {
    return git(root, ['symbolic-ref', '--short', 'HEAD']);
  } catch {
    throw new Rejected('Could not resolve current branch (detached HEAD?). Pass --branch <name>.');
  }
}

/** A branch cut before the commit named in the cutoff file is not checked. */
function isGrandfathered(root, branch) {
  let content;
  try {
    content = git(root, ['show', `origin/main:${CUTOFF_SHA_PATH}`]);
  } catch {
    return false;
  }
  const cutoff = content.split('\n', 1)[0].trim().toLowerCase();
  if (!SHA_RE.test(cutoff)) return false;
  if (!gitOk(root, ['rev-parse', '--verify', `${cutoff}^{commit}`])) return false;
  if (!gitOk(root, ['rev-parse', '--verify', branch])) return false;
  return !gitOk(root, ['merge-base', '--is-ancestor', cutoff, branch]);
}

function targetRepo(root) {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  let url;
  try {
    url = git(root, ['remote', 'get-url', 'origin']);
  } catch {
    throw new Rejected('Cannot tell which repository this is: no GITHUB_REPOSITORY, no origin.');
  }
  const match = /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(url);
  if (!match) throw new Rejected(`Cannot read owner/repo from the origin URL.`);
  return match[1];
}

async function verifyIssueOpen(repo, issue) {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!token) {
    throw new Rejected(`Missing GH_TOKEN / GITHUB_TOKEN: cannot verify issue #${issue}.`);
  }
  let response;
  let data;
  try {
    response = await fetch(`https://api.github.com/repos/${repo}/issues/${issue}`, {
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'branch-name-validator',
      },
    });
    if (response.ok) data = await response.json();
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new Rejected(`Timed out (${API_TIMEOUT_MS} ms) fetching issue #${issue}.`);
    }
    if (error instanceof SyntaxError) {
      throw new Rejected(`Invalid JSON from the GitHub API for issue #${issue}.`);
    }
    throw new Rejected(`Network error fetching issue #${issue}: ${printable(error?.message)}`);
  }
  if (response.status === 404) {
    throw new Rejected(`Issue #${issue} not accessible in ${repo} (missing or auth-denied).`);
  }
  if (!response.ok) {
    throw new Rejected(`GitHub API error (${response.status}) fetching issue #${issue}.`);
  }
  if (data.pull_request) throw new Rejected(`#${issue} is a pull request, not an issue.`);
  if (data.state !== 'open') {
    throw new Rejected(
      `Issue #${issue} is ${printable(data.state)}. Branch must reference an OPEN issue.`,
    );
  }
}

const CASES = [
  ['feature/63-branch-name-enforcement', 'ok'],
  ['fix/42-pty-resize-on-windows', 'ok'],
  ['bug/101-missing-idle-callback', 'ok'],
  ['feat/7-a', 'ok'],
  ['wip/63-foo', 'rejected'],
  ['feature/63_branch_name', 'rejected'],
  ['feature/63-Branch-Name', 'rejected'],
  ['feature/63--doubledash', 'rejected'],
  ['feature/0-foo', 'rejected'],
  ['feature/063-foo', 'rejected'],
  ['feature/63-', 'rejected'],
  [`feature/63-${'a'.repeat(51)}`, 'rejected'],
  [`feature/63-${'a'.repeat(50)}`, 'ok'],
  ['main', 'exempt'],
  ['release/1.2.0', 'exempt'],
  ['dependabot/npm_and_yarn/x-1.0.0', 'exempt'],
  ['mainline', 'rejected'],
];

function classify(branch) {
  if (isExempt(branch)) return 'exempt';
  try {
    parseBranch(branch);
    return 'ok';
  } catch {
    return 'rejected';
  }
}

function selfTest() {
  const failures = CASES.filter(([branch, expected]) => classify(branch) !== expected);
  for (const [branch, expected] of failures) {
    const got = classify(branch);
    process.stderr.write(`[branch-name] ${branch}: expected ${expected}, got ${got}\n`);
  }
  if (failures.length > 0) {
    process.stderr.write(`[branch-name] self-test FAIL: ${failures.length} case(s)\n`);
    return 1;
  }
  process.stdout.write(`[branch-name] self-test OK: ${CASES.length} cases\n`);
  return 0;
}

function parseArgs(argv) {
  const options = { root: process.cwd(), branch: null, checkIssue: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--check-issue') options.checkIssue = true;
    else if ((argv[i] === '--repo' || argv[i] === '--branch') && argv[i + 1] !== undefined) {
      if (argv[i] === '--repo') options.root = path.resolve(argv[i + 1]);
      else options.branch = argv[i + 1];
      i += 1;
    } else throw new Rejected(`unexpected argument '${printable(argv[i])}'`);
  }
  return options;
}

export async function main(argv) {
  if (argv.length === 1 && argv[0] === '--self-test') return selfTest();
  try {
    const options = parseArgs(argv);
    const branch = options.branch ?? currentBranch(options.root);
    if (isExempt(branch)) {
      process.stdout.write(`[branch-name] exempt: ${branch}\n`);
      return 0;
    }
    if (isGrandfathered(options.root, branch)) {
      process.stdout.write(`[branch-name] cut before enforcement: ${branch}\n`);
      return 0;
    }
    const issue = parseBranch(branch);
    if (options.checkIssue) await verifyIssueOpen(targetRepo(options.root), issue);
    process.stdout.write(`[branch-name] OK: ${branch}\n`);
    return 0;
  } catch (error) {
    // A Rejected message is ours and already escapes what came from outside.
    const text =
      error instanceof Rejected
        ? error.message
        : `Unexpected error: ${printable(error?.message ?? error)}`;
    process.stderr.write(`[branch-name] ${text}\n`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await main(process.argv.slice(2));
}
