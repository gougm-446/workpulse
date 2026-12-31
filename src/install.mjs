import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(fs.readFileSync(path.join(source,'package.json'),'utf8'));
export const version = manifest.version;
export const fromNpx = source.split(path.sep).includes('_npx') && process.env.npm_command === 'exec';

function exists(file) {
  return !!fs.lstatSync(file,{throwIfNoEntry:false});
}

function commandLocation(home) {
  const win = process.platform === 'win32';
  const dirs = (process.env.PATH || '').split(path.delimiter)
    .filter(dir=>path.isAbsolute(dir) && !dir.split(path.sep).some(s=>s==='_npx' || s==='node_modules'));
  const options = [path.join(home,'.local','bin'), path.join(home,'bin'), path.join(home,'.npm-global','bin')];
  if (win) options.unshift(path.join(process.env.APPDATA || path.join(home,'AppData','Roaming'),'npm'));
  const prefix = process.env.npm_config_prefix || process.env.npm_config_global_prefix;
  if (prefix && path.resolve(prefix).startsWith(home+path.sep)) options.push(win ? prefix : path.join(prefix,'bin'));
  const key = dir=>win ? path.resolve(dir).toLowerCase() : path.resolve(dir);
  const visible = options.filter(dir=>dirs.some(d=>key(dir)===key(d)));
  const bin = visible.find(dir=>{
    try {
      if (exists(dir)) fs.accessSync(dir,fs.constants.W_OK);
      return true;
    } catch { return false; }
  }) || options[0];
  const command = path.join(bin,win?'workpulse.cmd':'workpulse');
  for (const dir of dirs) {
    for (const name of (win ? ['workpulse.exe','workpulse.cmd','workpulse.bat','workpulse.ps1'] : ['workpulse'])) {
      const file = path.join(dir,name);
      if (exists(file) && key(file)!==key(command)) throw Error('检测到已有命令，已保留 '+file);
    }
  }
  return {command,bin,visible:visible.includes(bin)};
}

// Copy the published file list only. Never link a permanent command into npm's disposable cache.
export function install() {
  const home = os.homedir();
  const target = path.join(home,'.workpulse','runtime');
  const {command,bin,visible} = commandLocation(home);
  const win = process.platform==='win32';
  const launcher = win
    ? '@echo off\r\nnode "%USERPROFILE%\\.workpulse\\runtime\\launch.mjs" %*\r\n'
    : '#!/bin/sh\nexec node "$HOME/.workpulse/runtime/launch.mjs" "$@"\n';
  if (exists(command) && (!fs.lstatSync(command).isFile() || fs.readFileSync(command,'utf8')!==launcher)) {
    throw Error('已有同名命令，已保留 '+command);
  }
  fs.mkdirSync(target,{recursive:true,mode:0o700});
  fs.mkdirSync(bin,{recursive:true,mode:0o755});
  const staging = fs.mkdtempSync(path.join(target,'.install-'));
  const dest = path.join(target,version);
  try {
    for (const file of ['package.json',...manifest.files]) {
      const to = path.join(staging,file);
      fs.mkdirSync(path.dirname(to),{recursive:true});
      fs.copyFileSync(path.join(source,file),to);
    }
    if (!exists(dest)) {
      fs.renameSync(staging,dest);
    } else {
      // Repair a missing file on a repeat install without replacing user data.
      for (const file of ['package.json',...manifest.files]) {
        const filePath = path.join(dest,file);
        if (!exists(filePath)) {
          fs.mkdirSync(path.dirname(filePath),{recursive:true});
          fs.copyFileSync(path.join(staging,file),filePath,fs.constants.COPYFILE_EXCL);
        }
      }
    }
    const tmp = path.join(target,'launch-'+process.pid+'.tmp');
    fs.writeFileSync(tmp,"import './"+version+"/src/cli.mjs';\n",{mode:0o600,flag:'wx'});
    fs.renameSync(tmp,path.join(target,'launch.mjs'));
    if (!exists(command)) fs.writeFileSync(command,launcher,{mode:0o755,flag:'wx'});
  } finally {
    fs.rmSync(staging,{recursive:true,force:true});
  }
  console.log('WorkPulse '+version+' 已安装到当前用户目录。');
  if (visible) console.log('下次直接运行 workpulse，无需访问 GitHub。');
  else console.log('请将 '+bin+' 加入用户 PATH，重开终端后运行 workpulse。当前可直接运行 "'+command+'"。');
}
