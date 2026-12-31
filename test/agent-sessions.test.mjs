import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { AI_AGENTS, normalize, resolveAgent } from '../src/config.mjs';
import { discover, scanWorkspace } from '../src/scanner.mjs';
import { scanAgentSessions } from '../src/agent-sessions.mjs';

function git(dir, args) {
  execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
}

function initRepo(dir, branch = 'feat/demo', remoteUrl = '') {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.name', 'Test User']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'hello\n');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'chore: init']);
  if (branch && branch !== 'main') {
    git(dir, ['checkout', '-b', branch]);
    fs.writeFileSync(path.join(dir, 'feature.txt'), 'work\n');
    git(dir, ['add', '.']);
    git(dir, ['commit', '-m', 'feat: add feature']);
  }
  if (remoteUrl) {
    git(dir, ['remote', 'add', 'origin', remoteUrl]);
  }
}

test('outer workspace root discovers deep repos (depth > 4), nested repos under git root, and hidden .worktrees', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-depth-'));
  try {
    // Even if the outer workspace root itself has a .git directory, child repos must still be discovered
    initRepo(tmp, 'main', '');

    // 5 levels deep from tmp: a/b/c/d/repo-deep
    const deepRepo = path.join(tmp, 'a', 'b', 'c', 'd', 'repo-deep');
    initRepo(deepRepo, 'feat/deep_task', 'https://github.com/org/repo-deep.git');

    // Hidden .worktrees directory inside workspace
    const wtDir = path.join(tmp, '.worktrees', 'wt-hidden');
    fs.mkdirSync(path.dirname(wtDir), { recursive: true });
    git(deepRepo, ['worktree', 'add', '-b', 'feat/hidden_wt', wtDir, 'main']);
    fs.writeFileSync(path.join(wtDir, 'draft.txt'), 'wip\n');

    const cfg = normalize({ roots: [tmp], linked: false, scanDepth: 6 });
    const found = discover(cfg);
    const dirs = found.items.map((i) => fs.realpathSync(i.dir));

    assert.ok(dirs.includes(fs.realpathSync(deepRepo)), 'should find repo at depth 5 even when root has .git');
    assert.ok(dirs.includes(fs.realpathSync(wtDir)), 'should find worktree inside .worktrees');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('agent sessions respect selected agents, scope toggle, and mask remote submit capability when no remote exists', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-agents-'));
  const fakeHome = path.join(tmp, 'home');
  const workspace = path.join(tmp, 'workspace');
  const outsideDir = path.join(tmp, 'outside-notes');
  const repoWithRemote = path.join(workspace, 'team', 'app-remote');
  const repoLocalOnly = path.join(workspace, 'team', 'app-local');

  try {
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    initRepo(repoWithRemote, 'feat/remote_flow', 'https://github.com/org/app-remote.git');
    initRepo(repoLocalOnly, 'feat/local_only', '');

    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    // 1. Codex sessions: one inside repoWithRemote, one outside workspace, one internal WorkPulse prompt
    const codexDir = path.join(fakeHome, '.codex', 'sessions', '2026', '12', '31');
    fs.mkdirSync(codexDir, { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, '.codex', 'session_index.jsonl'),
      [
        JSON.stringify({ id: 'codex-in', thread_name: '优化远程流程', updated_at: nowIso }),
        JSON.stringify({ id: 'codex-out', thread_name: '外部调研对话', updated_at: nowIso }),
      ].join('\n') + '\n'
    );
    fs.writeFileSync(
      path.join(codexDir, 'rollout-in.jsonl'),
      JSON.stringify({
        type: 'session_meta',
        payload: { id: 'codex-in', cwd: repoWithRemote, git: { branch: 'feat/remote_flow' }, timestamp: nowIso },
      }) + '\n'
    );
    fs.writeFileSync(
      path.join(codexDir, 'rollout-out.jsonl'),
      JSON.stringify({ type: 'session_meta', payload: { id: 'codex-out', cwd: outsideDir, timestamp: nowIso } }) + '\n'
    );
    fs.writeFileSync(
      path.join(codexDir, 'rollout-tmp.jsonl'),
      JSON.stringify({ type: 'session_meta', payload: { id: 'codex-tmp', cwd: os.tmpdir(), timestamp: nowIso } }) + '\n'
    );

    // 2. Antigravity session (no git repo, outside workspace)
    const agLogs = path.join(fakeHome, '.gemini', 'antigravity', 'brain', 'ag-conv-1', '.system_generated', 'logs');
    fs.mkdirSync(agLogs, { recursive: true });
    fs.writeFileSync(
      path.join(agLogs, 'transcript.jsonl'),
      JSON.stringify({
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        created_at: nowIso,
        content: '<USER_REQUEST>\n梳理一下 Q4 架构升级思路\n</USER_REQUEST>',
      }) + '\n'
    );

    // 3. JoyCode session inside outsideDir
    const jcDir = path.join(fakeHome, '.joycode', 'sessions', '2026', '12', '31');
    fs.mkdirSync(jcDir, { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, '.joycode', 'session_index.jsonl'),
      JSON.stringify({ id: 'jc-1', thread_name: 'JoyCode 架构讨论', updated_at: nowIso }) + '\n'
    );
    fs.writeFileSync(
      path.join(jcDir, 'rollout-jc.jsonl'),
      JSON.stringify({ type: 'session_meta', payload: { id: 'jc-1', cwd: outsideDir, timestamp: nowIso } }) + '\n'
    );

    // Scope limited to workspace
    const scopedCfg = normalize({
      roots: [workspace],
      agentSources: ['codex', 'antigravity', 'joycode'],
      agentScopeAll: false,
      agentDays: 14,
    });
    const scopedSessions = scanAgentSessions(scopedCfg, { homeDir: fakeHome, nowMs: now });
    assert.deepEqual(scopedSessions.map((s) => s.id), ['codex-in']);

    // Scope all enabled
    const allCfg = normalize({
      roots: [workspace],
      agentSources: ['codex', 'antigravity', 'joycode'],
      agentScopeAll: true,
      agentDays: 14,
    });
    const scan = scanWorkspace(allCfg, { homeDir: fakeHome, nowMs: now });

    // repoWithRemote should have canSubmitCode = true and attached codex-in session
    const remoteTask = scan.tasks.find((t) => t.repos.includes('app-remote'));
    assert.ok(remoteTask, 'remote repo task exists');
    assert.equal(remoteTask.canSubmitCode, true);
    assert.equal(remoteTask.agentSessions.length, 1);
    assert.equal(remoteTask.agentSessions[0].id, 'codex-in');
    assert.equal(remoteTask.autoTitle, '优化远程流程');

    // repoLocalOnly has no remote -> canSubmitCode = false and mergeSummary = null
    const localTask = scan.tasks.find((t) => t.repos.includes('app-local'));
    assert.ok(localTask, 'local-only repo task exists');
    assert.equal(localTask.canSubmitCode, false);
    assert.equal(localTask.mergeSummary, null);

    // Standalone agent tasks (outsideDir / Antigravity) exist and have canSubmitCode = false
    const agTask = scan.tasks.find((t) => t.id === 'agent:antigravity:ag-conv-1');
    assert.ok(agTask, 'Antigravity conversation card created');
    assert.equal(agTask.source, 'agent');
    assert.equal(agTask.autoTitle, '梳理一下 Q4 架构升级思路');
    assert.equal(agTask.canSubmitCode, false);
    assert.equal(agTask.mergeSummary, null);

    const jcTask = scan.tasks.find((t) => t.id === 'agent:joycode:jc-1');
    assert.ok(jcTask, 'JoyCode conversation card created');
    assert.equal(jcTask.canSubmitCode, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('resolveAgent accepts a folder directory and finds matching CLI inside subdirectories', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-agent-dir-'));
  try {
    const nestedBinDir = path.join(tmp, 'custom-codex', 'cli', 'bin');
    fs.mkdirSync(nestedBinDir, { recursive: true });
    const fakeCodex = path.join(nestedBinDir, process.platform === 'win32' ? 'codex.cmd' : 'codex');
    fs.writeFileSync(fakeCodex, '#!/bin/sh\necho ok\n', { mode: 0o755 });

    const codexMeta = AI_AGENTS.find((a) => a.id === 'codex');
    const resolved = resolveAgent(codexMeta, { codex: path.join(tmp, 'custom-codex') }, []);
    assert.equal(resolved.available, true);
    assert.equal(fs.realpathSync(resolved.path), fs.realpathSync(fakeCodex));

    const emptyDir = path.join(tmp, 'empty');
    fs.mkdirSync(emptyDir, { recursive: true });
    const missing = resolveAgent(codexMeta, { codex: emptyDir }, []);
    assert.equal(missing.available, false);
    assert.match(missing.issue, /未找到/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
