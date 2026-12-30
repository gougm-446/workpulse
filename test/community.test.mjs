import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { normalize } from '../src/config.mjs';
import { extractJson } from '../src/report-ai.mjs';
import { discover, scanWorkspace } from '../src/scanner.mjs';
import { setDataDir, getDataDir } from '../src/store.mjs';
import { start } from '../src/server.mjs';

function runGit(dir, args) {
  execFileSync('git', ['-C', dir, ...args], {
    stdio: 'ignore',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
  });
}

test('配置校验拒绝根目录与主目录，校验分支名与邮箱格式', () => {
  assert.throws(() => normalize({ roots: [] }), /1 至 30/);
  assert.throws(() => normalize({ roots: ['/'] }), /避免扫描整个磁盘或主目录/);
  assert.throws(() => normalize({ roots: ['~'] }), /避免扫描整个磁盘或主目录/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-cfg-'));
  try {
    assert.throws(() => normalize({ roots: [tmp], test: 'qa', release: 'qa' }), /不能同名/);
    assert.throws(() => normalize({ roots: [tmp], test: '../bad' }), /分支名称/);
    assert.throws(() => normalize({ roots: [tmp], emails: ['not-an-email'] }), /提交邮箱/);

    const ok = normalize({
      roots: [tmp],
      main: '',
      test: 'qa',
      release: 'prod',
      prefix: 'demo_',
      platform: 'gitlab',
      emails: ['Dev@Example.test', 'dev@example.test'],
      linked: true,
      ai: false,
    });
    assert.equal(ok.roots.length, 1);
    assert.deepEqual(ok.emails, ['dev@example.test']);
    assert.equal(ok.platform, 'gitlab');
    assert.equal(ok.linked, true);
    assert.equal(ok.ai, false);
    assert.equal(ok.aiAgent, 'joycode');

    const withCodex = normalize({ roots: [tmp], ai: true, aiAgent: 'codex' });
    assert.equal(withCodex.ai, true);
    assert.equal(withCodex.aiAgent, 'codex');

    const fallbackAgent = normalize({ roots: [tmp], ai: true, aiAgent: 'unknown-agent' });
    assert.equal(fallbackAgent.aiAgent, 'joycode');

    assert.deepEqual(extractJson('```json\n{"overview":"ok","items":[]}\n```'), { overview: 'ok', items: [] });
    assert.deepEqual(extractJson('结果如下：{"overview":"ok","items":[]}'), { overview: 'ok', items: [] });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('自动识别自定义主干、按需包含目录外 Worktree，并剥离远程 URL 凭据', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-scan-'));
  try {
    const projectsDir = path.join(tmp, 'Demo Projects');
    const repoDir = path.join(projectsDir, 'sample');
    const outsideWt = path.join(tmp, 'outside-search');
    fs.mkdirSync(repoDir, { recursive: true });

    runGit(repoDir, ['init', '-q', '-b', 'trunk']);
    runGit(repoDir, ['config', 'user.name', 'Maintainer']);
    runGit(repoDir, ['config', 'user.email', 'maintainer@example.test']);
    runGit(repoDir, ['remote', 'add', 'origin', 'https://secret:my_token@gitlab.example.test/group/app.git']);
    runGit(repoDir, ['commit', '-q', '--allow-empty', '-m', 'init']);
    runGit(repoDir, ['config', 'user.name', 'Demo']);
    runGit(repoDir, ['config', 'user.email', 'dev@example.test']);
    runGit(repoDir, ['update-ref', 'refs/remotes/origin/qa', 'HEAD']);
    runGit(repoDir, ['worktree', 'add', '-q', '-b', 'feature/demo_search', outsideWt]);
    runGit(outsideWt, ['commit', '-q', '--allow-empty', '-m', 'feat: 搜索建议']);

    const baseCfg = normalize({
      roots: [projectsDir],
      main: '',
      test: 'qa',
      release: 'release',
      prefix: 'demo_',
      platform: 'auto',
      linked: false,
    });

    // linked=false 时不越界扫描目录外的 worktree，且干净的 trunk 主干不会误生成任务
    const unlinkedDiscovery = discover(baseCfg);
    assert.equal(unlinkedDiscovery.repoCount, 1);
    assert.equal(unlinkedDiscovery.items.filter((i) => i.kind === 'worktree').length, 0);
    const unlinkedScan = scanWorkspace(baseCfg);
    assert.equal(unlinkedScan.tasks.length, 0);

    // linked=true 时发现目录外 worktree，剥离 prefix 与 URL 凭据，且使用 trunk 作为对比主干
    const linkedCfg = { ...baseCfg, linked: true };
    const linkedDiscovery = discover(linkedCfg);
    assert.equal(linkedDiscovery.items.filter((i) => i.kind === 'worktree').length, 1);

    const linkedScan = scanWorkspace(linkedCfg);
    assert.equal(linkedScan.tasks.length, 1);
    const task = linkedScan.tasks[0];
    assert.equal(task.topicKey, 'search');
    assert.equal(task.autoTitle, '搜索建议');
    const wt = task.worktrees[0];
    assert.equal(wt.main, 'trunk');
    assert.equal(wt.links.repoUrl, 'https://gitlab.example.test/group/app');
    assert.ok(!JSON.stringify(linkedScan).includes('secret'));
    assert.ok(!JSON.stringify(linkedScan).includes('my_token'));
    assert.equal(wt.links.compareUrl, 'https://gitlab.example.test/group/app/-/compare/trunk...feature%2Fdemo_search');
    assert.equal(wt.links.mrCreateUrl, 'https://gitlab.example.test/group/app/-/merge_requests/new');
    assert.equal(wt.links.test, 'https://gitlab.example.test/group/app/-/compare/qa...feature%2Fdemo_search');

    // 支持自定义新建合并请求地址模板（如 Coding / 内部托管平台 /compare）
    const tplCfg = normalize({
      roots: [projectsDir],
      main: '',
      test: 'qa',
      release: 'release',
      prefix: 'demo_',
      platform: 'auto',
      mrTemplate: 'https://code.example.test/codingRoot/{path}/compare',
      linked: true,
    });
    const tplScan = scanWorkspace(tplCfg);
    assert.equal(tplScan.tasks[0].worktrees[0].links.mrCreateUrl, 'https://code.example.test/codingRoot/group/app/compare');
    assert.throws(() => normalize({ roots: [projectsDir], mrTemplate: 'javascript:alert(1)' }), /模板/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('首次启动强制引导配置、同源校验兼容 localhost 与 127.0.0.1、AI 总结默认关闭', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-srv-'));
  const prevDir = getDataDir();
  const dataDir = path.join(tmp, 'data');
  const repoDir = path.join(tmp, 'code', 'demo-app');
  fs.mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, ['init', '-q', '-b', 'main']);
  runGit(repoDir, ['config', 'user.name', 'Alice']);
  runGit(repoDir, ['config', 'user.email', 'alice@example.test']);
  runGit(repoDir, ['commit', '-q', '--allow-empty', '-m', 'init']);
  runGit(repoDir, ['checkout', '-q', '-b', 'feat/onboarding']);
  runGit(repoDir, ['commit', '-q', '--allow-empty', '-m', 'feat: 初始化引导']);

  setDataDir(dataDir);
  const server = start(0, false);
  try {
    if (!server.listening) {
      await new Promise((resolve) => server.once('listening', resolve));
    }
    const port = server.address().port;
    const base127 = `http://127.0.0.1:${port}`;
    const baseLocal = `http://localhost:${port}`;

    // 未配置时首页 302 到 /setup.html，API 返回 409
    const homeRes = await fetch(`${base127}/`, { redirect: 'manual' });
    assert.equal(homeRes.status, 302);
    assert.equal(homeRes.headers.get('location'), '/setup.html');

    const boardBefore = await fetch(`${base127}/api/board`);
    assert.equal(boardBefore.status, 409);

    // localhost Host 同样允许读取配置，并返回可用 Agent 列表与默认 joycode
    const cfgLocal = await fetch(`${baseLocal}/api/config`);
    assert.equal(cfgLocal.status, 200);
    const cfgData = await cfgLocal.json();
    assert.equal(cfgData.config.aiAgent, 'joycode');
    assert.ok(Array.isArray(cfgData.agents) && cfgData.agents[0]?.id === 'joycode');

    // 跨站 Origin 调用目录选择框和修改配置均被 403 拒绝
    const evilPick = await fetch(`${base127}/api/pick-folder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' },
      body: '{}',
    });
    assert.equal(evilPick.status, 403);

    // 跨站 Origin 的写操作被 403 拒绝
    const evilPatch = await fetch(`${base127}/api/config`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' },
      body: JSON.stringify({ roots: [path.join(tmp, 'code')] }),
    });
    assert.equal(evilPatch.status, 403);

    // 正常预览与保存配置
    const previewRes = await fetch(`${base127}/api/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base127 },
      body: JSON.stringify({ roots: [path.join(tmp, 'code')], emails: [], linked: false }),
    });
    assert.equal(previewRes.status, 200);
    const preview = await previewRes.json();
    assert.equal(preview.repoCount, 1);

    const saveRes = await fetch(`${base127}/api/config`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Origin: base127 },
      body: JSON.stringify({
        roots: [path.join(tmp, 'code')],
        emails: [],
        main: '',
        test: 'test',
        release: 'release',
        prefix: '',
        platform: 'auto',
        linked: false,
        ai: false,
      }),
    });
    assert.equal(saveRes.status, 200);

    // 配置完成后看板正常开放，且 AI 总结因默认关闭被拒绝调用
    const boardAfter = await fetch(`${base127}/api/board`);
    assert.equal(boardAfter.status, 200);
    const board = await boardAfter.json();
    assert.equal(board.dataDir, dataDir);
    assert.equal(board.tasks.length, 1);
    assert.equal(board.tasks[0].title, '初始化引导');

    const aiRes = await fetch(`${base127}/api/report-summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base127 },
      body: JSON.stringify({ unit: 'day', anchor: '2026-12-30', taskIds: [board.tasks[0].id], mode: 'generate' }),
    });
    assert.equal(aiRes.status, 403);

    // 刷新扫描期间访问 /setup.html 不会卡顿，且能正常返回设置页
    const refreshPromise = fetch(`${base127}/api/board?refresh=1`).catch(() => null);
    const setupRes = await fetch(`${base127}/setup.html`);
    assert.equal(setupRes.status, 200);
    await refreshPromise;
  } finally {
    await new Promise((resolve) => server.close(resolve));
    setDataDir(prevDir);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
