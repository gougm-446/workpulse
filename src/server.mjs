import http from 'node:http';
import { Worker } from 'node:worker_threads';
import { installJoyCode, joyLogin } from './joycode.mjs';
import { summaryRequest, verifyJoyCode } from './report-ai.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { agentPaths, AI_AGENTS, SESSION_AGENTS, resolveAgent, normalize, globalIdentity, suggestRoots, detectAvailableAgents } from './config.mjs';
import { scanAgentSessions } from './agent-sessions.mjs';
import { fetchActiveRepos } from './scanner.mjs';
import {
  loadState,
  saveState,
  mergeScannedWithState,
  writeMarkdownSnapshot,
  getDataDir,
  getSnapshotPath,
} from './store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const HOST = '127.0.0.1';

function openLocal(target) {
  const program = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer.exe' : 'xdg-open';
  execFile(program, [target], err => {
    if (err) console.warn('自动打开失败，请手动打开本地地址或目录。');
  });
}

function runPicker(program, args) {
  return new Promise((resolve, reject) => {
    execFile(program, args, { encoding: 'utf8', timeout: 120000 }, (err, stdout, stderr) => {
      if (!err) return resolve({ cancelled: false, stdout: stdout.trim() });
      if (err.code === 'ENOENT') return reject(Object.assign(Error('当前环境不支持系统目录选择框，请手动输入路径'), { code: 'ENOENT' }));
      if (/User canceled|-128/i.test(stderr) || err.code === 1) return resolve({ cancelled: true, stdout: '' });
      reject(Error('无法打开文件夹选择框，请手动输入路径'));
    });
  });
}

async function pickFolders() {
  if (process.platform === 'darwin') {
    const script = [
      'set picked to choose folder with prompt "选择代码目录（按住 ⌘ 可多选）" with multiple selections allowed',
      'set out to ""',
      'repeat with f in picked',
      '  set out to out & POSIX path of f & linefeed',
      'end repeat',
      'return out',
    ].join('\n');
    const res = await runPicker('osascript', ['-e', script]);
    if (res.cancelled) return { cancelled: true, paths: [] };
    const paths = res.stdout.split(/\r?\n/).map(s => s.trim().replace(/\/+$/, '') || '/').filter(Boolean);
    return { cancelled: false, paths: [...new Set(paths)] };
  }
  if (process.platform === 'win32') {
    const ps = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
      '$d.Description = "选择代码目录"',
      'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }',
    ].join('; ');
    const res = await runPicker('powershell.exe', ['-NoProfile', '-STA', '-Command', ps]);
    if (res.cancelled || !res.stdout) return { cancelled: true, paths: [] };
    return { cancelled: false, paths: [res.stdout] };
  }
  try {
    const res = await runPicker('zenity', ['--file-selection', '--directory', '--multiple', '--separator=\n', '--title=选择代码目录']);
    if (res.cancelled) return { cancelled: true, paths: [] };
    return { cancelled: false, paths: [...new Set(res.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean))] };
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    const res = await runPicker('kdialog', ['--getexistingdirectory', process.cwd()]);
    if (res.cancelled || !res.stdout) return { cancelled: true, paths: [] };
    return { cancelled: false, paths: [res.stdout] };
  }
}

const WORKER_FILE = new URL('./scan-worker.mjs', import.meta.url);
let cachedScan = null;
let activeScan = null;

function makeCancelledError() {
  return Object.assign(Error('扫描已取消'), { code: 'SCAN_CANCELLED' });
}

function runWorkerOp(op, config) {
  let settled = false;
  let rejectFn;
  const worker = new Worker(WORKER_FILE, { workerData: { op, config } });
  const promise = new Promise((resolve, reject) => {
    rejectFn = reject;
    worker.once('message', (msg) => {
      if (settled) return;
      settled = true;
      if (msg?.ok) resolve(msg.result);
      else reject(Error(msg?.error || '扫描失败'));
    });
    worker.once('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    worker.once('exit', (code) => {
      if (settled) return;
      settled = true;
      reject(code === 0 ? makeCancelledError() : Error('扫描进程异常退出'));
    });
  });
  const cancel = () => {
    if (!settled) {
      settled = true;
      rejectFn?.(makeCancelledError());
    }
    worker.terminate().catch(() => { });
  };
  return { worker, promise, cancel };
}

function cancelActiveScan() {
  if (!activeScan) return;
  const current = activeScan;
  activeScan = null;
  current.cancel();
}

function scanCacheKey(config) {
  return JSON.stringify({
    roots: config.roots,
    linked: config.linked,
    scanDepth: config.scanDepth,
    agentSources: config.agentSources,
    agentScopeAll: config.agentScopeAll,
    agentDays: config.agentDays,
  });
}

async function getScan(force = false, snapshot = true, res = null) {
  const state = loadState();
  const rootKey = scanCacheKey(state.config);
  if (!cachedScan || force || cachedScan.cacheKey !== rootKey) {
    if (force && activeScan) cancelActiveScan();
    if (!activeScan || activeScan.rootKey !== rootKey) {
      cancelActiveScan();
      const job = runWorkerOp('scan', state.config);
      const entry = {
        rootKey,
        waiters: 0,
        cancel: job.cancel,
        promise: job.promise.then((result) => {
          if (activeScan === entry) {
            cachedScan = { ...result, cacheKey: rootKey };
            activeScan = null;
          }
          return result;
        }, (err) => {
          if (activeScan === entry) activeScan = null;
          throw err;
        }),
      };
      activeScan = entry;
    }
    const entry = activeScan;
    entry.waiters += 1;
    const onClose = () => {
      if (res && !res.writableEnded) {
        entry.waiters = Math.max(0, entry.waiters - 1);
        if (entry.waiters === 0 && activeScan === entry) cancelActiveScan();
      }
    };
    res?.once('close', onClose);
    try {
      await entry.promise;
    } finally {
      res?.off('close', onClose);
      entry.waiters = Math.max(0, entry.waiters - 1);
    }
  }
  const board = mergeScannedWithState(cachedScan, state);
  if (snapshot) writeMarkdownSnapshot(board);
  return { board, state };
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    req.setEncoding('utf8');
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function serveStatic(req, res, pathname) {
  let filePath = path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname);
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }
  const ext = path.extname(resolved);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(resolved).pipe(res);
}

let joyBusy = false;
async function joyAction(body,login) {
  const paths = agentPaths(body?.agentPaths);
  const joy = AI_AGENTS.find(a=>a.id==='joycode');
  const result = (ok,message,needsLogin=false)=>({ok,message,needsLogin,agents:detectAvailableAgents(paths)});
  if (joyBusy) return result(false,'JoyCode 正在接入，请稍后重试');
  joyBusy = true;
  try {
    let agent = resolveAgent(joy,paths);
    if (!login && body?.install === true && !paths.joycode) {
      await installJoyCode(body.repair === true);
      agent = resolveAgent(joy,paths);
    }
    if (!agent.available) return result(false,agent.issue);
    let state = await joyLogin(agent.command);
    if (login) {
      if (state!=='signed-in') state = await joyLogin(agent.command,true);
      return state==='signed-in' ? result(true,'JoyCode 已登录。') : result(false,'未能确认登录状态，请重试',true);
    }
    if (state==='signed-out') return result(false,'已找到 CLI，请先登录 JoyCode。',true);
    await verifyJoyCode(paths);
    return result(true,'已通过 JoyCode 生成示例报告。保存设置后，即可在日、周、月报点击「AI 总结」。');
  } catch (err) {
    const message = err.code ? '接入失败，请检查目录权限和企业网络' : err.message;
    return result(false,message,login || /登录状态|请先登录/.test(message));
  } finally {
    joyBusy = false;
  }
}

const server = http.createServer(async (req, res) => {
  try {
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader('Cache-Control','no-store');
    const port = server.address().port;
    const allowedOrigins = new Set([`http://${HOST}:${port}`, `http://localhost:${port}`]);
    const reqHostOrigin = req.headers.host ? `http://${req.headers.host}` : '';
    if (!allowedOrigins.has(reqHostOrigin) ||
        (req.headers.origin && !allowedOrigins.has(req.headers.origin)) ||
        (req.method !== 'GET' && req.method !== 'HEAD' &&
          (!allowedOrigins.has(req.headers.origin) || req.headers['content-type']?.split(';')[0] !== 'application/json'))) {
      return sendJson(res, 403, { error: '请从本机工作台打开' });
    }
    const url = new URL(req.url, reqHostOrigin);
    const pathname = url.pathname;

    if (pathname === '/setup.html' && req.method === 'GET') {
      cancelActiveScan();
      return serveStatic(req, res, pathname);
    }
    if (['/api/joycode/connect','/api/joycode/login'].includes(pathname) && req.method==='POST') {
      try {
        const result = await joyAction(await readJsonBody(req),pathname==='/api/joycode/login');
        return sendJson(res,200,result);
      } catch (err) {
        return sendJson(res,400,{error:err.message});
      }
    }
    if (pathname === '/api/agents' && req.method === 'POST') {
      const body = await readJsonBody(req);
      try { return sendJson(res,200,{agents:detectAvailableAgents(body.agentPaths)}); }
      catch (err) { return sendJson(res,400,{error:err.message}); }
    }
    if (pathname === '/api/config' && req.method === 'GET') {
      cancelActiveScan();
      const { config } = loadState();
      return sendJson(res, 200, {
        config,
        identity: globalIdentity(),
        suggestions: suggestRoots(),
        agents: detectAvailableAgents(config.agentPaths),
        sessionAgents: SESSION_AGENTS,
      });
    }
    if (pathname === '/api/pick-folder' && req.method === 'POST') {
      try {
        return sendJson(res, 200, await pickFolders());
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
    }
    if ((pathname === '/api/preview' && req.method === 'POST') ||
        (pathname === '/api/config' && req.method === 'PATCH')) {
      cancelActiveScan();
      let config;
      try { config = normalize(await readJsonBody(req)); }
      catch (e) { return sendJson(res, 400, { error: e.message }); }
      if (pathname === '/api/preview') {
        const job = runWorkerOp('discover', config);
        const onClose = () => { if (!res.writableEnded) job.cancel(); };
        res.once('close', onClose);
        try {
          const { items, repoCount, identities } = await job.promise;
          const agentSessionCount = config.agentSources?.length
            ? scanAgentSessions(config, { knownPaths: items.map((i) => i.dir) }).length
            : 0;
          return sendJson(res, 200, {
            repoCount,
            worktrees: items.filter(i => i.kind === 'worktree').length,
            identities,
            agentSessionCount,
          });
        } finally {
          res.off('close', onClose);
        }
      }
      const state = loadState();
      state.config = config;
      saveState(state);
      cachedScan = null;
      return sendJson(res, 200, { ok: true });
    }
    if (pathname==='/' || pathname==='/index.html' || pathname.startsWith('/api/')) {
      if (!loadState().config.roots.length) {
        if (pathname.startsWith('/api/')) return sendJson(res,409,{error:'请先配置工作区'});
        res.writeHead(302,{Location:'/setup.html'});
        return res.end();
      }
    }
    if (pathname === '/api/report-summary' && req.method === 'POST') {
      const body = await readJsonBody(req);
      if (!loadState().config.ai) return sendJson(res,403,{error:'请先在工作区设置开启 AI 总结'});
      const { board } = await getScan(false, false, res);
      return sendJson(res, 200, await summaryRequest(board, body));
    }

    if (pathname === '/api/board' && ['GET','POST'].includes(req.method)) {
      const force = url.searchParams.get('refresh') === '1';
      const doFetch = req.method==='POST' && url.searchParams.get('fetch') === '1';
      let fetchedRepos = [];
      if (doFetch) {
        const { board: currentBoard } = await getScan(false, true, res);
        fetchedRepos = fetchActiveRepos(currentBoard.rootDir, currentBoard.tasks);
      }
      const { board } = await getScan(force || doFetch, true, res);
      return sendJson(res, 200, {
        ...board,
        fetchedRepos,
        dataDir: getDataDir(),
        snapshotPath: getSnapshotPath(),
      });
    }

    if (pathname === '/api/tasks' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const title = String(body.title || '').trim();
      if (!title) return sendJson(res, 400, { error: '标题不能为空' });

      const state = loadState();
      const now = new Date().toISOString();
      const task = {
        id: `manual:${Date.now()}`,
        title,
        status: body.status || 'in_progress',
        category: body.category || 'other',
        nextStep: String(body.nextStep || '').trim(),
        blocker: String(body.blocker || '').trim(),
        createdAt: now,
        updatedAt: now,
      };
      state.manualTasks.unshift(task);
      saveState(state);
      const { board } = await getScan(false, true, res);
      return sendJson(res, 201, { task, board });
    }

    if (pathname.startsWith('/api/tasks/') && req.method === 'PATCH') {
      const taskId = decodeURIComponent(pathname.slice('/api/tasks/'.length));
      const body = await readJsonBody(req);
      const state = loadState();
      const now = new Date().toISOString();

      const previous = taskId.startsWith('manual:')
        ? state.manualTasks.find((t) => t.id === taskId)
        : state.overrides[taskId];
      const before = { ...previous };

      if (taskId.startsWith('manual:')) {
        const target = state.manualTasks.find((t) => t.id === taskId);
        if (!target) return sendJson(res, 404, { error: '任务不存在' });
        if (body.title !== undefined) target.title = String(body.title).trim() || target.title;
        if (body.status !== undefined) target.status = body.status;
        if (body.groupLabel !== undefined) target.groupLabel = String(body.groupLabel ?? '').trim().slice(0,60);
        if (body.category !== undefined) target.category = body.category;
        if (body.nextStep !== undefined) target.nextStep = String(body.nextStep);
        if (body.blocker !== undefined) target.blocker = String(body.blocker);
        target.updatedAt = now;
      } else {
        const prev = state.overrides[taskId] || {};
        state.overrides[taskId] = {
          ...prev,
          ...(body.groupLabel !== undefined ? {groupLabel:String(body.groupLabel ?? '').trim().slice(0,60)} : {}),
          ...(body.title !== undefined ? { title: String(body.title).trim() } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.category !== undefined ? { category: body.category } : {}),
          ...(body.nextStep !== undefined ? { nextStep: String(body.nextStep) } : {}),
          ...(body.blocker !== undefined ? { blocker: String(body.blocker) } : {}),
          updatedAt: now,
        };
      }

      const after = taskId.startsWith('manual:') ? previous : state.overrides[taskId];
      const changes = {};
      for (const key of ['status', 'nextStep', 'blocker', 'title', 'category']) {
        if (body[key] !== undefined && before[key] !== after[key]) changes[key] = after[key];
      }
      if (Object.keys(changes).length) {
        // Preserve the last known edit for tasks that predate the activity log.
        if (before.updatedAt && before.updatedAt !== before.createdAt &&
            !state.dailyLogs.some((e) => e.taskId === taskId && e.changes)) {
          state.dailyLogs.push({ taskId, createdAt: before.updatedAt, changes: {} });
        }
        state.dailyLogs.push({ taskId, createdAt: now, changes });
      }
      saveState(state);
      const { board } = await getScan(false, true, res);
      return sendJson(res, 200, { ok: true, board });
    }

    if (pathname.startsWith('/api/tasks/') && req.method === 'DELETE') {
      const taskId = decodeURIComponent(pathname.slice('/api/tasks/'.length));
      const state = loadState();
      if (taskId.startsWith('manual:')) {
        state.manualTasks = state.manualTasks.filter((t) => t.id !== taskId);
        delete state.notes[taskId];
        state.dailyLogs = state.dailyLogs.filter((e) => e.taskId !== taskId);
      } else {
        state.overrides[taskId] = {
          ...(state.overrides[taskId] || {}),
          status: 'archived',
          updatedAt: new Date().toISOString(),
        };
      }
      saveState(state);
      const { board } = await getScan(false, true, res);
      return sendJson(res, 200, { ok: true, board });
    }

    if (pathname === '/api/notes' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const taskId = String(body.taskId || '');
      const text = String(body.text || '').trim();
      if (!taskId || !text) return sendJson(res, 400, { error: '参数不完整' });

      const state = loadState();
      if (!state.notes[taskId]) state.notes[taskId] = [];
      const note = {
        id: `n_${Date.now()}`,
        text,
        createdAt: new Date().toISOString(),
      };
      state.notes[taskId].unshift(note);
      saveState(state);
      const { board } = await getScan(false, true, res);
      return sendJson(res, 201, { note, board });
    }

    if (pathname === '/api/open-path' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const targetPath = String(body.path || '');
      const allowed = (await getScan(false, false, res)).board.tasks.some(
        (t) =>
          t.requirement?.path === targetPath ||
          t.agentCwd === targetPath ||
          (t.agentSessions || []).some((s) => s.cwd === targetPath) ||
          t.worktrees.some((w) => w.path === targetPath)
      );
      if (!allowed || !targetPath || !fs.existsSync(targetPath)) {
        return sendJson(res, 400, { error: '路径不存在' });
      }
      openLocal(targetPath);
      return sendJson(res, 200, { ok: true });
    }

    serveStatic(req, res, pathname);
  } catch (err) {
    if (err?.code === 'SCAN_CANCELLED') {
      if (!res.destroyed && !res.writableEnded) sendJson(res, 409, { error: '扫描已取消', cancelled: true });
      return;
    }
    if (!res.destroyed && !res.writableEnded) {
      sendJson(res, 500, { error: err.message || 'Internal Server Error' });
    }
  }
});

server.on('close', cancelActiveScan);

export function start(port, openBrowser, openSetup = false) {
  server.on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? '端口已占用，请检查已运行的工作台或使用 --port 指定其他端口。' : error.message);
    process.exitCode = 1;
  });
  server.listen(port, HOST, () => {
    const baseUrl = 'http://' + HOST + ':' + server.address().port + '/';
    const targetUrl = openSetup ? baseUrl + 'setup.html' : baseUrl;
    console.log('WorkPulse · ' + baseUrl + '  (Ctrl+C 停止)');
    if (openBrowser) openLocal(targetUrl);
  });
  return server;
}
