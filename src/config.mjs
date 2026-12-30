import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const defaults = {
  roots: [], emails: [], main:'', test:'test', release:'release', prefix:'',
  platform:'auto', linked:false, ai:false
};

export function normalize(input) {
  const roots = input.roots;
  if (!Array.isArray(roots) || !roots.length || roots.length > 30) throw Error('请填写 1 至 30 个代码目录');
  const homeReal = safeRealpath(os.homedir());
  const dirs = roots.map(value=>{
    const dir = String(value).trim().replace(/^~(?=[/\\]|$)/,()=>os.homedir());
    if (!path.isAbsolute(dir)) throw Error('请使用绝对路径或 ~/ 开头的路径');
    let real;
    try {
      real = fs.realpathSync(dir);
      if (!fs.statSync(real).isDirectory()) throw Error();
      fs.accessSync(real,fs.constants.R_OK);
    } catch { throw Error('目录不存在或无法读取 · '+dir); }
    if (real === path.parse(real).root || (homeReal && real === homeReal)) {
      throw Error('请选择具体项目或代码目录，避免扫描整个磁盘或主目录');
    }
    return real;
  });
  const config = {...defaults,roots:[...new Set(dirs)]};
  for (const key of ['main','test','release']) {
    const name = String(input[key] ?? defaults[key]).trim();
    if (name || key!=='main') {
      if (!/^[\p{L}\p{N}_][\p{L}\p{N}._/-]{0,99}$/u.test(name) || /\.\.|\/\.|\/\/|[./]$|\.lock($|\/)/.test(name)) throw Error('请检查分支名称');
    }
    config[key] = name;
  }
  if (new Set([config.main,config.test,config.release]).size!==3) throw Error('各环境分支不能同名');
  config.linked = input.linked===true;
  config.ai = input.ai===true;
  config.prefix = String(input.prefix || '').trim().slice(0,64);
  if (['github','gitlab','auto'].includes(input.platform)) config.platform = input.platform;
  const emails = Array.isArray(input.emails) ? input.emails : [];
  config.emails = [...new Set(emails.map(e=>String(e).trim().toLowerCase()).filter(Boolean))];
  if (config.emails.some(e=>!/^\S+@\S+$/.test(e))) throw Error('请检查提交邮箱，用逗号分隔');
  return config;
}

function safeRealpath(p) {
  try { return fs.realpathSync(p); } catch { return ''; }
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
  const read = field=>{
    try { return execFileSync('git',['config','--global','--get','user.'+field],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim(); }
    catch { return ''; }
  };
  return [read('name'),read('email')].filter(Boolean).join(' · ');
}
