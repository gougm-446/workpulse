import { desktopInstalled, managedJoyCode } from './joycode.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const AI_AGENTS = [
  { id: 'joycode', label: 'JoyCode', bins: ['joycode-cli','joycode'] },
  { id: 'codex', label: 'Codex', bins: ['codex'] },
  { id: 'antigravity', label: 'Antigravity', bins: ['agy'] },
  { id: 'claude', label: 'Claude Code', bins: ['claude'] },
  { id: 'cursor', label: 'Cursor Agent', bins: ['cursor-agent', 'agent'] },
];

export const AI_AGENT_IDS = AI_AGENTS.map((a) => a.id);

export const SESSION_AGENTS = [
  { id: 'codex', label: 'Codex' },
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'joycode', label: 'JoyCode' },
  { id: 'claude', label: 'Claude Code' },
];

export const SESSION_AGENT_IDS = SESSION_AGENTS.map((a) => a.id);

export const defaults = {
  roots: [], emails: [], main: '', test: 'test', release: 'release', prefix: '',
  platform: 'auto', mrTemplate: '', linked: false, scanDepth: 6,
  agentSources: [], agentScopeAll: false, agentDays: 14,
  ai: false, aiAgent: 'joycode', agentPaths: {}
};

export function normalize(input) {
  const roots = input.roots;
  if (!Array.isArray(roots) || !roots.length || roots.length > 30) throw Error('请填写 1 至 30 个代码目录');
  const homeReal = safeRealpath(os.homedir());
  const dirs = roots.map(value => {
    const dir = String(value).trim().replace(/^~(?=[/\\]|$)/, () => os.homedir());
    if (!path.isAbsolute(dir)) throw Error('请使用绝对路径或 ~/ 开头的路径');
    let real;
    try {
      real = fs.realpathSync(dir);
      if (!fs.statSync(real).isDirectory()) throw Error();
      fs.accessSync(real, fs.constants.R_OK);
    } catch { throw Error('目录不存在或无法读取 · ' + dir); }
    if (real === path.parse(real).root || (homeReal && real === homeReal)) {
      throw Error('请选择具体项目或代码目录，避免扫描整个磁盘或主目录');
    }
    return real;
  });
  const config = { ...defaults, roots: [...new Set(dirs)] };
  for (const key of ['main', 'test', 'release']) {
    const name = String(input[key] ?? defaults[key]).trim();
    if (name || key !== 'main') {
      if (!/^[\p{L}\p{N}_][\p{L}\p{N}._/-]{0,99}$/u.test(name) || /\.\.|\/\.|\/\/|[./]$|\.lock($|\/)/.test(name)) throw Error('请检查分支名称');
    }
    config[key] = name;
  }
  if (new Set([config.main, config.test, config.release]).size !== 3) throw Error('各环境分支不能同名');
  config.linked = input.linked === true;
  const depthNum = Number.parseInt(input.scanDepth, 10);
  config.scanDepth = Number.isFinite(depthNum) ? Math.min(10, Math.max(2, depthNum)) : defaults.scanDepth;
  const rawSources = Array.isArray(input.agentSources) ? input.agentSources : [];
  config.agentSources = [...new Set(rawSources.map((s) => String(s || '').trim()).filter((s) => SESSION_AGENT_IDS.includes(s)))];
  config.agentScopeAll = input.agentScopeAll === true;
  const daysNum = Number.parseInt(input.agentDays, 10);
  config.agentDays = Number.isFinite(daysNum) ? Math.min(90, Math.max(1, daysNum)) : defaults.agentDays;
  config.ai = input.ai === true;
  config.aiAgent = AI_AGENT_IDS.includes(input.aiAgent) ? input.aiAgent : defaults.aiAgent;
  config.agentPaths = agentPaths(input.agentPaths);
  config.prefix = String(input.prefix || '').trim().slice(0, 64);
  if (['github', 'gitlab', 'auto'].includes(input.platform)) config.platform = input.platform;
  const tpl = String(input.mrTemplate || '').trim().slice(0, 300);
  if (tpl && !/^https?:\/\//i.test(tpl.replace('{repo}', 'https://x'))) throw Error('合并请求地址模板需以 http(s):// 或 {repo} 开头');
  config.mrTemplate = tpl;
  const emails = Array.isArray(input.emails) ? input.emails : [];
  config.emails = [...new Set(emails.map(e => String(e).trim().toLowerCase()).filter(Boolean))];
  if (config.emails.some(e => !/^\S+@\S+$/.test(e))) throw Error('请检查提交邮箱，用逗号分隔');
  return config;
}

function safeRealpath(p) {
  try { return fs.realpathSync(p); } catch { return ''; }
}

function isExecutableFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    fs.accessSync(filePath, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function searchDirs() {
  const home = os.homedir();
  const dirs = (process.env.PATH || '').split(path.delimiter)
    .map(dir=>dir.replace(/^"|"$/g,'')).filter(dir=>path.isAbsolute(dir) && !dir.split(path.sep).includes('node_modules'));
  const prefix = process.env.npm_config_prefix || process.env.npm_config_global_prefix;
  if (prefix && path.isAbsolute(prefix)) dirs.push(process.platform==='win32' ? prefix : path.join(prefix,'bin'));
  dirs.push(path.dirname(process.execPath));
  for (const sub of ['.joycode/bin','.joycode/cli/bin','.local/bin','bin','.npm-global/bin','.npm/bin',
    '.gemini/antigravity/bin','.claude/local','.claude/local/bin','.cursor/bin',
    '.fnm/current/bin','Library/Application Support/fnm/aliases/default/bin',
    '.yarn/bin','.config/yarn/global/node_modules/.bin',
    '.volta/bin','.bun/bin','.local/share/pnpm','Library/pnpm','.asdf/shims','.local/share/mise/shims']) {
    dirs.push(path.join(home,sub));
  }
  if (process.platform === 'win32') {
    dirs.push(path.join(process.env.APPDATA || path.join(home,'AppData','Roaming'),'npm'),
      path.join(process.env.LOCALAPPDATA || path.join(home,'AppData','Local'),'pnpm'),
      path.join(home,'scoop','shims'));
  } else {
    dirs.push('/opt/homebrew/bin','/usr/local/bin','/Applications/Antigravity.app/Contents/Resources/app/bin');
    const versions = path.join(process.env.NVM_DIR || path.join(home,'.nvm'),'versions/node');
    try {
      for (const v of fs.readdirSync(versions).sort((a,b)=>b.localeCompare(a,'en',{numeric:true}))) {
        if (/^v\d/.test(v)) dirs.push(path.join(versions,v,'bin'));
      }
    } catch { /* nvm is optional */ }
  }
  return [...new Set(dirs)];
}

function isDirectory(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function findBinInDir(rootDir, bins, exts, maxDepth = 3) {
  const candidates = [];
  const seen = new Set();
  const pushFile = (f) => {
    const norm = path.normalize(f);
    if (!seen.has(norm)) {
      seen.add(norm);
      candidates.push(norm);
    }
  };
  const checkDir = (dir) => {
    for (const name of bins) {
      for (const ext of exts) {
        const f = path.join(dir, name + ext);
        if (fs.lstatSync(f, { throwIfNoEntry: false })) pushFile(f);
      }
    }
  };

  // Priority subdirs first (fast path)
  for (const sub of ['', 'bin', 'cli/bin', 'local', 'local/bin', 'node_modules/.bin', 'Contents/Resources/app/bin']) {
    const dir = sub ? path.join(rootDir, sub) : rootDir;
    if (isDirectory(dir)) checkDir(dir);
  }

  // Bounded recursive fallback for custom installations
  const skip = new Set(['.git', 'node_modules', 'dist', 'build', 'target', 'coverage', '.cache']);
  let visited = 0;
  function walk(dir, depth) {
    if (depth > maxDepth || visited >= 400) return;
    visited += 1;
    checkDir(dir);
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (skip.has(e.name)) continue;
      walk(path.join(dir, e.name), depth + 1);
    }
  }
  walk(rootDir, 0);
  return candidates;
}

export function agentPaths(input) {
  const paths = {};
  for (const {id,bins} of AI_AGENTS) {
    const value = String(input?.[id] || '').trim().replace(/^~(?=[/\\]|$)/,()=>os.homedir());
    if (!value) continue;
    if (!path.isAbsolute(value) || /[\0\r\n]/.test(value)) {
      throw Error('请输入 '+bins.join(' 或 ')+' 的完整文件路径或所在目录，不要附带命令参数');
    }
    const normalized = path.normalize(value);
    const name = path.basename(normalized).replace(/\.(exe|cmd)$/i,'').toLowerCase();
    if (!bins.includes(name) && !isDirectory(normalized)) {
      throw Error('请输入 '+bins.join(' 或 ')+' 的完整文件路径，或已存在的文件夹目录');
    }
    paths[id] = normalized;
  }
  return paths;
}

// Standard Windows npm shims launch a JS entry point. Run Node directly, never interpolate a report into cmd.exe.
function invocation(file) {
  if (process.platform!=='win32' || !/\.cmd$/i.test(file)) return {bin:file,args:[]};
  const shim = fs.readFileSync(file,'utf8');
  const entry = shim.match(/"(?:%dp0%|%~dp0)[\\/]?(node_modules[\\/][^"]+\.[cm]?js)"/i)?.[1];
  if (!entry) return null;
  const script = path.resolve(path.dirname(file),entry);
  return fs.existsSync(script) ? {bin:process.execPath,args:[script]} : null;
}

// A previous opt-in session helper used the CLI filename but cannot generate summaries unattended.
function isSessionHelper(file) {
  if (fs.statSync(file).size > 32768) return false;
  return fs.readFileSync(file,'utf8').includes('WorkPulse / JoyCode desktop session helper');
}

export function resolveAgent(meta, paths = {}, dirs) {
  const {id,label,bins} = meta;
  const custom = agentPaths(paths)[id];
  const exts = process.platform==='win32' ? ['.exe','.cmd'] : [''];
  const joy = id==='joycode';
  const info = joy ? {desktopInstalled:desktopInstalled(),managed:false} : {};
  const locations = dirs ?? searchDirs();
  const customIsDir = Boolean(custom && isDirectory(custom));
  const candidates = custom
    ? (customIsDir ? findBinInDir(custom, bins, exts) : [custom])
    : bins.flatMap(name=>locations.flatMap(dir=>exts.map(ext=>path.join(dir,name+ext))));
  if (joy && !custom && !dirs) candidates.unshift(managedJoyCode());
  let issue = '';
  for (const file of candidates) {
    try {
      const real = safeRealpath(file);
      if (!real) {
        if (!issue && fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink()) issue = '命令链接已失效 · '+file;
        continue;
      }
      if (id==='joycode' && /[\\/]Resources[\\/]app[\\/]bin[\\/]joycode(?:\.cmd)?$/i.test(real)) {
        issue = '只找到 JoyCode IDE 启动器，需要支持 exec 的 Agent CLI';
        continue;
      }
      if (!isExecutableFile(file)) {
        issue = '文件不可执行 · '+file;
        continue;
      }
      if (joy && isSessionHelper(real)) {
        issue = '旧版会话助手不支持自动生成，请清空路径并接入 JoyCode CLI';
        continue;
      }
      if (joy) info.managed = file===managedJoyCode();
      // npm's local .cmd shim uses .. rather than the global node_modules path.
      const command = info.managed
        ? {bin:process.execPath,args:[path.resolve(path.dirname(file),'../@joycode/joycode-cli/bin/joycode.js')]}
        : invocation(file);
      if (command) return {id,label,available:true,path:file,command,...info};
      issue = '无法识别此启动脚本，请指定 CLI 可执行文件';
    } catch { /* inaccessible directories are skipped */ }
  }
  if (!issue && !custom && info.desktopInstalled) {
    issue = '检测到 JoyCode 桌面应用，未找到支持 exec 的独立 CLI';
  }
  return {
    id,label,available:false,path:'',...info,
    issue:issue || (customIsDir
      ? '在目录 '+custom+' 中未找到 '+bins.join(' 或 ')+' 可执行文件'
      : custom ? '指定路径不存在或无法访问' : '未找到 '+label+' CLI')
  };
}

export function detectAvailableAgents(paths = {}) {
  return AI_AGENTS.map(meta=>{
    const {command,...info} = resolveAgent(meta,paths);
    return info;
  });
}

export function suggestRoots(cwd = process.cwd()) {
  const home = os.homedir();
  const homeReal = safeRealpath(home);
  const tmpReal = safeRealpath(os.tmpdir());
  const formatHome = (p) => (homeReal && p.startsWith(homeReal + path.sep) ? '~/' + path.relative(homeReal, p) : p);
  const seen = new Set();
  const list = [];

  function tryAdd(candidate, checkGitOrCommon = false) {
    const real = safeRealpath(candidate);
    if (!real || seen.has(real)) return;
    if (real === path.parse(real).root || real === homeReal) return;
    if (tmpReal && (real === tmpReal || real.startsWith(tmpReal + path.sep))) return;
    if (real.includes(`${path.sep}_npx${path.sep}`) || real.includes(`${path.sep}node_modules${path.sep}`)) return;
    try {
      if (!fs.statSync(real).isDirectory()) return;
      fs.accessSync(real, fs.constants.R_OK);
      if (checkGitOrCommon) {
        const entries = fs.readdirSync(real, { withFileTypes: true });
        const looksLikeCodeDir = entries.some((e) => e.name === '.git' || (e.isDirectory() && !e.name.startsWith('.')));
        if (!looksLikeCodeDir) return;
      }
      seen.add(real);
      list.push(formatHome(real));
    } catch { /* ignore unreadable dirs */ }
  }

  tryAdd(cwd, true);
  if (homeReal) {
    for (const folder of ['projects', 'Projects', 'work', 'Work', 'workspace', 'Workspace', 'code', 'Code', 'repos', 'dev']) {
      tryAdd(path.join(homeReal, folder), false);
    }
  }
  return list.slice(0, 6);
}

export function globalIdentity() {
  const read = field => {
    try { return execFileSync('git', ['config', '--global', '--get', 'user.' + field], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
    catch { return ''; }
  };
  return [read('name'), read('email')].filter(Boolean).join(' · ');
}
