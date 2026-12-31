import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  classifyEntry,
  enrichEntriesWithPrMetadata,
  inferLabelFromTitle,
  parseGitLog,
  parseReleaseConfig,
  renderReleaseNotes,
} from './generate-sdk-release-notes.mjs';

const SAMPLE_RELEASE_YAML = `changelog:
  categories:
    - title: 'New'
      labels:
        - 'enhancement'
        - 'feat'
    - title: 'Fixed'
      labels:
        - 'bug'
        - 'fix'
    - title: 'Faster & Leaner'
      labels:
        - 'perf'
    - title: 'Improvements'
      labels:
        - '*'
  exclude:
    labels:
      - 'chore'
      - 'ci'
      - 'build'
      - 'internal'
`;

test('parseReleaseConfig reads categories and exclude labels from release.yml', () => {
  const config = parseReleaseConfig(SAMPLE_RELEASE_YAML);
  assert.deepEqual(
    config.categories.map((c) => c.title),
    ['New', 'Fixed', 'Faster & Leaner', 'Improvements'],
  );
  assert.deepEqual(config.excludeLabels, ['chore', 'ci', 'build', 'internal']);
});

test('inferLabelFromTitle maps conventional commit prefixes to labels', () => {
  assert.equal(inferLabelFromTitle('feat(sdk): add hideLauncher'), 'enhancement');
  assert.equal(inferLabelFromTitle('fix!: handle missing manifest'), 'bug');
  assert.equal(inferLabelFromTitle('perf(sdk): cache schema'), 'perf');
  assert.equal(inferLabelFromTitle('chore(sdk): release 4.27.0'), 'chore');
  assert.equal(inferLabelFromTitle('ci: speed up build'), 'ci');
  assert.equal(inferLabelFromTitle('docs(sdk): update guide'), 'documentation');
  assert.equal(inferLabelFromTitle('Update README'), null);
});

test('parseGitLog handles merge commits, squash commits, and direct commits', () => {
  const raw = [
    'aaa111\x1fXoshbin\x1fchore(sdk): release 4.27.0\x1f',
    'bbb222\x1fXoshbin\x1fMerge pull request #1208 from Xoshbin/feat/net\x1ffeat(network): add loopback permission',
    'ccc333\x1fXoshbin\x1ffix(sdk): preserve error code (#1201)\x1f',
    'ddd444\x1fXoshbin\x1fMerge pull request #1208 from Xoshbin/feat/net\x1ffeat(network): add loopback permission',
  ].join('\x1e');

  const parsed = parseGitLog(raw);
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed[0], {
    sha: 'aaa111',
    prNumber: null,
    title: 'chore(sdk): release 4.27.0',
    author: 'Xoshbin',
    authorLogin: null,
    labels: [],
  });
  assert.deepEqual(parsed[1], {
    sha: 'bbb222',
    prNumber: 1208,
    title: 'feat(network): add loopback permission',
    author: 'Xoshbin',
    authorLogin: null,
    labels: [],
  });
  assert.deepEqual(parsed[2], {
    sha: 'ccc333',
    prNumber: 1201,
    title: 'fix(sdk): preserve error code',
    author: 'Xoshbin',
    authorLogin: null,
    labels: [],
  });
});

test('classifyEntry excludes chore/ci PRs even when labels are missing', () => {
  const config = parseReleaseConfig(SAMPLE_RELEASE_YAML);

  assert.equal(classifyEntry({ title: 'chore(sdk): release 4.27.0', labels: [] }, config), null);
  assert.equal(classifyEntry({ title: 'ci(sdk): fix publish step', labels: [] }, config), null);
  assert.equal(classifyEntry({ title: 'feat(sdk): skip me', labels: ['chore'] }, config), null);
  assert.equal(
    classifyEntry({ title: 'chore(sdk): actually a fix', labels: ['bug'] }, config),
    'Fixed',
  );
  assert.equal(classifyEntry({ title: 'feat(sdk): add api', labels: [] }, config), 'New');
  assert.equal(classifyEntry({ title: 'fix(sdk): bug fix', labels: [] }, config), 'Fixed');
  assert.equal(classifyEntry({ title: 'docs(sdk): guide', labels: [] }, config), 'Improvements');
});

test('renderReleaseNotes groups entries and appends Full Changelog link', () => {
  const config = parseReleaseConfig(SAMPLE_RELEASE_YAML);
  const markdown = renderReleaseNotes({
    entries: [
      {
        sha: 'aaa',
        prNumber: null,
        title: 'chore(sdk): release 4.27.0',
        author: 'Xoshbin',
        labels: [],
      },
      {
        sha: 'bbb',
        prNumber: 1211,
        title: 'feat(sdk): expose hideLauncher in workers',
        author: 'Xoshbin',
        authorLogin: 'Xoshbin',
        labels: ['enhancement'],
      },
      {
        sha: 'ccc',
        prNumber: 1208,
        title: 'feat(network): add opt-in network:loopback permission',
        author: 'Khoshbin Ali Ahmed',
        authorLogin: null,
        labels: [],
      },
      {
        sha: 'ddd',
        prNumber: 1202,
        title: 'fix(sdk): handle empty payload',
        author: 'contrib',
        authorLogin: 'contrib',
        labels: ['bug'],
      },
    ],
    repo: 'Xoshbin/asyar',
    prevTag: 'sdk-v4.26.0',
    currentTag: 'sdk-v4.27.0',
    config,
  });

  assert.match(markdown, /^## What's Changed/m);
  assert.match(
    markdown,
    /### New\n\* feat\(sdk\): expose hideLauncher in workers by @Xoshbin in https:\/\/github\.com\/Xoshbin\/asyar\/pull\/1211/,
  );
  assert.match(
    markdown,
    /\* feat\(network\): add opt-in network:loopback permission by Khoshbin Ali Ahmed in https:\/\/github\.com\/Xoshbin\/asyar\/pull\/1208/,
  );
  assert.match(
    markdown,
    /### Fixed\n\* fix\(sdk\): handle empty payload by @contrib in https:\/\/github\.com\/Xoshbin\/asyar\/pull\/1202/,
  );
  assert.doesNotMatch(markdown, /chore\(sdk\)/);
  assert.match(
    markdown,
    /\*\*Full Changelog\*\*: https:\/\/github\.com\/Xoshbin\/asyar\/compare\/sdk-v4\.26\.0\.\.\.sdk-v4\.27\.0/,
  );
});

test('renderReleaseNotes outputs maintenance message when all entries are excluded', () => {
  const config = parseReleaseConfig(SAMPLE_RELEASE_YAML);
  const markdown = renderReleaseNotes({
    entries: [
      {
        sha: 'aaa',
        prNumber: null,
        title: 'chore(sdk): release 4.27.0',
        author: 'Xoshbin',
        labels: [],
      },
    ],
    repo: 'Xoshbin/asyar',
    prevTag: 'sdk-v4.26.0',
    currentTag: 'sdk-v4.27.0',
    config,
  });

  assert.match(markdown, /Internal maintenance release — no public SDK API changes\./);
  assert.match(markdown, /\*\*Full Changelog\*\*: .*sdk-v4\.26\.0\.\.\.sdk-v4\.27\.0/);
});

test('enrichEntriesWithPrMetadata applies GitHub PR labels, login, and title', async () => {
  const enriched = await enrichEntriesWithPrMetadata(
    [{ sha: 'bbb', prNumber: 1211, title: 'old title', author: 'Old Name', labels: [] }],
    {
      repo: 'Xoshbin/asyar',
      token: 'test-token',
      fetchImpl: async () => ({
        ok: true,
        async json() {
          return {
            title: 'feat(sdk): expose hideLauncher in workers',
            user: { login: 'Xoshbin' },
            labels: [{ name: 'enhancement' }],
          };
        },
      }),
    },
  );

  assert.deepEqual(enriched, [
    {
      sha: 'bbb',
      prNumber: 1211,
      title: 'feat(sdk): expose hideLauncher in workers',
      author: 'Xoshbin',
      authorLogin: 'Xoshbin',
      labels: ['enhancement'],
    },
  ]);
});

test('enrichEntriesWithPrMetadata falls back to git metadata when fetch or json parsing throws', async () => {
  const originalEntry = {
    sha: 'bbb',
    prNumber: 1211,
    title: 'git title',
    author: 'Git Author',
    authorLogin: null,
    labels: [],
  };

  const afterNetworkError = await enrichEntriesWithPrMetadata([originalEntry], {
    repo: 'Xoshbin/asyar',
    token: 'test-token',
    fetchImpl: async () => {
      throw new Error('network down');
    },
  });
  assert.deepEqual(afterNetworkError, [originalEntry]);

  const afterJsonError = await enrichEntriesWithPrMetadata([originalEntry], {
    repo: 'Xoshbin/asyar',
    token: 'test-token',
    fetchImpl: async () => ({
      ok: true,
      async json() {
        throw new SyntaxError('Unexpected token');
      },
    }),
  });
  assert.deepEqual(afterJsonError, [originalEntry]);
});
