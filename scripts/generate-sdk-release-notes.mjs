#!/usr/bin/env node
/**
 * Generate release notes scoped to commits/PRs that touched `asyar-sdk/`.
 *
 * GitHub's native `generate_release_notes` supports only a single
 * `.github/release.yml` per repository and cannot filter by file path, which
 * caused `sdk-v*` releases to list launcher-only PRs. This script reads the
 * category and exclusion rules from `.github/release.yml`, filters to commits
 * touching `asyar-sdk/` between `prevTag..currentTag`, and falls back to the
 * Conventional Commit title prefix when a PR is missing labels.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_SDK_PATH = 'asyar-sdk/';

/** Mirrors `TYPE_TO_LABEL` in `.github/workflows/pr-labeler.yml`. */
export const TYPE_TO_LABEL = {
  feat: 'enhancement',
  fix: 'bug',
  perf: 'perf',
  chore: 'chore',
  ci: 'ci',
  build: 'build',
  test: 'internal',
  style: 'internal',
  docs: 'documentation',
};

const DEFAULT_CONFIG = {
  categories: [
    { title: 'New', labels: ['enhancement', 'feature', 'feat', 'new'] },
    { title: 'Fixed', labels: ['bug', 'fix', 'bugfix'] },
    { title: 'Faster & Leaner', labels: ['performance', 'perf', 'speed', 'optimization'] },
    { title: 'Improvements', labels: ['*'] },
  ],
  excludeLabels: ['chore', 'ci', 'dependencies', 'build', 'internal', 'skip-changelog', 'ignore'],
};

/**
 * Parse the subset of `.github/release.yml` used by this repo without adding a
 * YAML dependency to the root workspace.
 */
export function parseReleaseConfig(yamlText) {
  const categories = [];
  const excludeLabels = [];

  let section = null;
  let listKey = null;
  let currentCategory = null;

  for (const rawLine of yamlText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    const indent = rawLine.match(/^ */)[0].length;

    if (indent === 2 && trimmed === 'categories:') {
      section = 'categories';
      listKey = null;
      currentCategory = null;
      continue;
    }
    if (indent === 2 && trimmed === 'exclude:') {
      section = 'exclude';
      listKey = null;
      currentCategory = null;
      continue;
    }

    if (section === 'categories') {
      const titleMatch = trimmed.match(/^-\s+title:\s*(.+)$/);
      if (titleMatch) {
        currentCategory = { title: unquote(titleMatch[1]), labels: [] };
        categories.push(currentCategory);
        listKey = null;
        continue;
      }
      if (trimmed === 'labels:' && currentCategory) {
        listKey = 'categoryLabels';
        continue;
      }
      if (listKey === 'categoryLabels' && trimmed.startsWith('- ')) {
        currentCategory.labels.push(unquote(trimmed.slice(2)));
      }
    } else if (section === 'exclude') {
      if (trimmed === 'labels:') {
        listKey = 'excludeLabels';
        continue;
      }
      if (listKey === 'excludeLabels' && trimmed.startsWith('- ')) {
        excludeLabels.push(unquote(trimmed.slice(2)));
      }
    }
  }

  return {
    categories: categories.length > 0 ? categories : DEFAULT_CONFIG.categories,
    excludeLabels: excludeLabels.length > 0 ? excludeLabels : DEFAULT_CONFIG.excludeLabels,
  };
}

function unquote(value) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/** Map a Conventional Commit title prefix to its corresponding label name. */
export function inferLabelFromTitle(title) {
  const match = String(title || '').match(/^([a-zA-Z]+)(?:\([^)]+\))?!?:\s/);
  if (!match) {
    return null;
  }
  const commitType = match[1].toLowerCase();
  return TYPE_TO_LABEL[commitType] ?? null;
}

/**
 * Parse `git log --first-parent --pretty=format:%H%x1f%an%x1f%s%x1f%b%x1e` output
 * into deduplicated commit/PR entries.
 */
export function parseGitLog(rawOutput) {
  const entries = [];
  const seenPrNumbers = new Set();

  for (const record of rawOutput.split('\x1e')) {
    const cleaned = record.replace(/^\r?\n+/, '').trimEnd();
    if (!cleaned) {
      continue;
    }

    const [sha = '', author = '', subject = '', ...bodyParts] = cleaned.split('\x1f');
    const body = bodyParts.join('\x1f').trim();

    let prNumber = null;
    let title = subject.trim();

    const mergeMatch = title.match(/^Merge pull request #(\d+) from /);
    if (mergeMatch) {
      prNumber = Number(mergeMatch[1]);
      const firstBodyLine = body
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean);
      title = firstBodyLine || title;
    } else {
      const squashMatch = title.match(/\s\(#(\d+)\)$/);
      if (squashMatch) {
        prNumber = Number(squashMatch[1]);
        title = title.slice(0, squashMatch.index).trim();
      }
    }

    if (prNumber !== null) {
      if (seenPrNumbers.has(prNumber)) {
        continue;
      }
      seenPrNumbers.add(prNumber);
    }

    entries.push({
      sha: sha.trim(),
      prNumber,
      title,
      author: author.trim(),
      authorLogin: null,
      labels: [],
    });
  }

  return entries;
}

/** Decide whether an entry should be excluded and which category owns it. */
export function classifyEntry(entry, config = DEFAULT_CONFIG) {
  const excludeSet = new Set(config.excludeLabels.map((label) => label.toLowerCase()));
  const prLabels = (entry.labels || []).map((label) => label.toLowerCase());
  const prefixLabel = inferLabelFromTitle(entry.title)?.toLowerCase() ?? null;

  if (prLabels.some((label) => excludeSet.has(label))) {
    return null;
  }

  const labelSet = new Set(prLabels);
  let fallbackTitle = null;

  for (const category of config.categories) {
    const normalized = category.labels.map((label) => label.toLowerCase());
    if (normalized.includes('*')) {
      fallbackTitle = category.title;
      continue;
    }
    if (normalized.some((label) => labelSet.has(label))) {
      return category.title;
    }
  }

  if (prefixLabel && excludeSet.has(prefixLabel)) {
    return null;
  }

  if (prefixLabel) {
    for (const category of config.categories) {
      const normalized = category.labels.map((label) => label.toLowerCase());
      if (normalized.includes(prefixLabel)) {
        return category.title;
      }
    }
  }

  return fallbackTitle ?? 'Improvements';
}

/** Render markdown release notes matching GitHub's native release notes style. */
export function renderReleaseNotes({
  entries,
  repo,
  prevTag,
  currentTag,
  config = DEFAULT_CONFIG,
}) {
  const buckets = new Map();
  for (const category of config.categories) {
    buckets.set(category.title, []);
  }

  for (const entry of entries) {
    const categoryTitle = classifyEntry(entry, config);
    if (!categoryTitle) {
      continue;
    }
    if (!buckets.has(categoryTitle)) {
      buckets.set(categoryTitle, []);
    }
    buckets.get(categoryTitle).push(entry);
  }

  const lines = [];
  let hasEntries = false;

  for (const [title, items] of buckets.entries()) {
    if (items.length === 0) {
      continue;
    }
    if (!hasEntries) {
      lines.push("## What's Changed");
      hasEntries = true;
    }
    lines.push(`### ${title}`);
    for (const item of items) {
      const authorPart = item.authorLogin
        ? ` by @${item.authorLogin}`
        : item.author
          ? ` by ${item.author}`
          : '';
      const refPart =
        item.prNumber !== null && repo
          ? ` in https://github.com/${repo}/pull/${item.prNumber}`
          : item.sha
            ? ` (${item.sha.slice(0, 7)})`
            : '';
      lines.push(`* ${item.title}${authorPart}${refPart}`);
    }
  }

  if (!hasEntries) {
    lines.push('Internal maintenance release — no public SDK API changes.');
  }

  if (prevTag && currentTag && repo) {
    lines.push('');
    lines.push(`**Full Changelog**: https://github.com/${repo}/compare/${prevTag}...${currentTag}`);
  }

  return `${lines.join('\n')}\n`;
}

/** Fetch PR title, labels, and login from the GitHub REST API. */
export async function enrichEntriesWithPrMetadata(
  entries,
  { repo, token, fetchImpl = globalThis.fetch },
) {
  if (!repo || !fetchImpl) {
    return entries;
  }

  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const enriched = [];
  for (const entry of entries) {
    if (entry.prNumber === null) {
      enriched.push(entry);
      continue;
    }

    const url = `https://api.github.com/repos/${repo}/pulls/${entry.prNumber}`;
    try {
      const response = await fetchImpl(url, { headers });
      if (!response.ok) {
        console.warn(
          `Warning: could not fetch PR #${entry.prNumber} metadata (${response.status}); using git commit metadata.`,
        );
        enriched.push(entry);
        continue;
      }

      const pr = await response.json();
      enriched.push({
        ...entry,
        title: pr.title || entry.title,
        author: pr.user?.login || entry.author,
        authorLogin: pr.user?.login || entry.authorLogin || null,
        labels: Array.isArray(pr.labels)
          ? pr.labels.map((label) => label.name).filter(Boolean)
          : [],
      });
    } catch (error) {
      console.warn(
        `Warning: failed to fetch PR #${entry.prNumber} metadata (${error.message}); using git commit metadata.`,
      );
      enriched.push(entry);
    }
  }

  return enriched;
}

function parseArgs(argv) {
  const args = {
    prevTag: '',
    currentTag: '',
    repo: process.env.GITHUB_REPOSITORY || '',
    path: DEFAULT_SDK_PATH,
    configPath: '.github/release.yml',
    output: '',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    switch (arg) {
      case '--prev-tag':
        args.prevTag = next ?? '';
        i += 1;
        break;
      case '--current-tag':
        args.currentTag = next ?? '';
        i += 1;
        break;
      case '--repo':
        args.repo = next ?? '';
        i += 1;
        break;
      case '--path':
        args.path = next ?? DEFAULT_SDK_PATH;
        i += 1;
        break;
      case '--config':
        args.configPath = next ?? '.github/release.yml';
        i += 1;
        break;
      case '--output':
        args.output = next ?? '';
        i += 1;
        break;
      default:
        break;
    }
  }

  return args;
}

function readGitLog({ prevTag, currentTag, path }) {
  const range = prevTag ? `${prevTag}..${currentTag}` : currentTag;
  return execFileSync(
    'git',
    ['log', '--first-parent', '--pretty=format:%H%x1f%an%x1f%s%x1f%b%x1e', range, '--', path],
    { encoding: 'utf8' },
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.currentTag) {
    console.error('Error: --current-tag is required.');
    process.exit(1);
  }

  let config = DEFAULT_CONFIG;
  try {
    const yamlText = readFileSync(resolve(args.configPath), 'utf8');
    config = parseReleaseConfig(yamlText);
  } catch (error) {
    console.warn(`Warning: could not read ${args.configPath}: ${error.message}`);
  }

  const rawLog = readGitLog({
    prevTag: args.prevTag,
    currentTag: args.currentTag,
    path: args.path,
  });
  const parsed = parseGitLog(rawLog);
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  const entries = await enrichEntriesWithPrMetadata(parsed, { repo: args.repo, token });
  const markdown = renderReleaseNotes({
    entries,
    repo: args.repo,
    prevTag: args.prevTag,
    currentTag: args.currentTag,
    config,
  });

  if (args.output) {
    writeFileSync(resolve(args.output), markdown, 'utf8');
  } else {
    process.stdout.write(markdown);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
