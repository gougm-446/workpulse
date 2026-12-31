import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const version = '1.0.19';
const platform = process.platform+'-'+process.arch;
const packageName = '@joycode/joycode-cli';
const integrity = {
  'cli':'sha512-IOpWCfMq5ExGmDJ3fAZ/ogcQcJeukPWlMeOCOJx9q45e1Pe8SA+ne3IeKQN0dMDhQwchhYe1NAOe+cfI2FbHvw==',
  'darwin-arm64':'sha512-xuj9VxcYMXrJgf37ZE4+EiRQrxIqCmyXXNB25+rchLeZk7tVc9yoI0KTaz0+zY8p0nu+zIAUAVB5W49prWDRiA==',
  'darwin-x64':'sha512-NBY0Y9eWzfRvJ0qdyG3SvSx7EBMKU/WSHTErO1c9nRtL6iSqaRm5PBlqRbKn114y5sb1HNLIke84hwGZTIVLuA==',
  'linux-arm64':'sha512-nXwffvPOZEj3+C0LC8WPt3wHFE/Ayi4pc//NbbWR7n86HLpU36LFEoy0xKMeOG0ALu4AGoJavTHkb+3cdSY+UA==',
  'linux-x64':'sha512-qjLDwdQscKJpVLqxC0lH/qaaRLnuA/dUMCDnrRLp7r9f5uS52CUP1wrvQmty8CGdSO0h/Gj7LpbPqlES7Hibww==',
  'win32-x64':'sha512-0CesQ9REL97KEsVOd1HiKliIi6Rfsi4XZQd+t9VfyDJeXmrTk9S1AUm5iMPqEPY3mxJpZ0Xxwn1E9hgXeahOsg==',
};

export function desktopInstalled() {
  const home = os.homedir();
  const paths = process.platform === 'darwin'
    ? ['/Applications',path.join(home,'Applications')].map(dir=>path.join(dir,'JoyCode.app/Contents/MacOS/JoyCode'))
    : process.platform === 'win32'
      ? [process.env.ProgramFiles, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA,'Programs')]
        .filter(Boolean).map(dir=>path.join(dir,'JoyCode','JoyCode.exe'))
      : ['/opt/JoyCode/joycode',path.join(home,'.local/share/applications/joycode.desktop'),'/usr/share/applications/joycode.desktop'];
  return paths.some(file=>fs.existsSync(file));
}

function targetDir() {
  return path.join(os.homedir(),'.workpulse','tools','joycode',version+'-'+platform);
}
export function managedJoyCode(dir = targetDir()) {
  return path.join(dir,'node_modules','.bin',process.platform==='win32'?'joycode-cli.cmd':'joycode-cli');
}

// The CLI handles credentials itself. Do not forward unrelated API keys, project variables or npm auth.
export function joyEnv(bin) {
  const env = {
    HOME:os.homedir(), PATH:[path.dirname(bin),path.dirname(process.execPath),process.env.PATH].join(path.delimiter),
    LANG:'en_US.UTF-8', TMPDIR:os.tmpdir(), JOYCODE_DISABLE_TELEMETRY:'1', JOYCODE_NO_AUTO_REPAIR:'1'
  };
  for (const key of ['JOYCODE_HOME','SystemRoot','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP',
    'DISPLAY','WAYLAND_DISPLAY','XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS','HTTPS_PROXY','NO_PROXY','NODE_EXTRA_CA_CERTS']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function npmCommand() {
  const dir = path.dirname(process.execPath);
  const cli = [process.env.npm_execpath, path.join(dir,'node_modules/npm/bin/npm-cli.js'),
    path.resolve(dir,'../lib/node_modules/npm/bin/npm-cli.js')].find(p=>p && path.basename(p)==='npm-cli.js' && fs.existsSync(p));
  if (cli) return [process.execPath,cli];
  if (process.platform !== 'win32') return ['npm'];
  throw Error('找不到 npm，请检查 Node.js 安装');
}

// The user explicitly requests installation. Fetch only these two pinned archives;
// no project dependencies, global changes, lifecycle scripts or remote code in the WorkPulse package.
export async function installJoyCode(repair = false) {
  const [major,minor] = process.versions.node.split('.').map(Number);
  if (major<22 || (major===22 && minor<22)) throw Error('一键接入需要 Node.js 22.22.0 或更高版本');
  if (!integrity[platform]) throw Error('当前平台不支持自动安装，请配置本机 JoyCode CLI');
  if (!repair && fs.existsSync(managedJoyCode())) return;
  const target = targetDir();
  const parent = path.dirname(target);
  await fs.promises.mkdir(parent,{recursive:true,mode:0o700});
  const tmp = await fs.promises.mkdtemp(path.join(parent,'.install-'));
  try {
    const deps = {[packageName]:version,[packageName+'-'+platform]:version};
    const packages = {'':{dependencies:deps}};
    for (const name of Object.keys(deps)) {
      const wrapper = name===packageName;
      packages['node_modules/'+name] = {
        version, integrity:integrity[wrapper?'cli':platform],
        resolved:'https://registry.m.jd.com/'+name+'/download/'+name+'-'+version+'.tgz',
        ...(wrapper ? {bin:{'joycode-cli':'bin/joycode.js'}} : {})
      };
    }
    await fs.promises.writeFile(path.join(tmp,'package.json'),JSON.stringify({private:true,dependencies:deps}));
    await fs.promises.writeFile(path.join(tmp,'package-lock.json'),JSON.stringify({lockfileVersion:3,requires:true,packages}));
    const [bin,...args] = npmCommand();
    try {
      await run(bin,[...args,'ci','--prefix',tmp,'--ignore-scripts','--no-audit','--no-fund','--no-update-notifier','--bin-links=true',
        '--replace-registry-host=never','--fetch-retries=1','--fetch-timeout=240000','--loglevel=error'],
        {cwd:tmp,timeout:360000,windowsHide:true,maxBuffer:1024*1024});
    } catch (err) {
      if (/EINTEGRITY/.test(err.stderr)) throw Error('JoyCode 安装包校验失败，已停止安装');
      throw Error('未能安装 JoyCode CLI，请检查企业网络、npm 和可用磁盘空间后重试');
    }
    try {
      const {stdout,stderr} = await run(process.execPath,[path.join(tmp,'node_modules',packageName,'bin/joycode.js'),'--version'],
        {cwd:tmp,env:joyEnv(process.execPath),timeout:15000,windowsHide:true});
      if (!fs.existsSync(managedJoyCode(tmp)) || !(stdout+stderr).includes('joycode-cli '+version)) throw Error();
    } catch { throw Error('JoyCode CLI 安装自检未通过，请检查系统架构和执行权限'); }
    // Only swap our own versioned directory after the replacement passed its self-test.
    if (!fs.existsSync(target)) {
      await fs.promises.rename(tmp,target);
    } else {
      const previous = tmp+'-previous';
      await fs.promises.rename(target,previous);
      try { await fs.promises.rename(tmp,target); }
      catch (err) { await fs.promises.rename(previous,target); throw err; }
      await fs.promises.rm(previous,{recursive:true,force:true}).catch(()=>{});
    }
  } finally {
    await fs.promises.rm(tmp,{recursive:true,force:true});
  }
}

export async function joyLogin(command, interactive = false) {
  const {bin,args} = command;
  const cwd = await fs.promises.mkdtemp(path.join(os.tmpdir(),'wp-login-'));
  const options = {cwd,env:joyEnv(bin),windowsHide:true,maxBuffer:256*1024};
  try {
    if (interactive) {
      await run(bin,[...args,'login'],{...options,timeout:120000})
        .catch(err=>{ throw Error(err.killed ? '登录超时，请重试或使用下方终端命令' : '登录未完成，请重试或使用下方终端命令'); });
    }
    const status = await run(bin,[...args,'login','status'],{...options,timeout:12000})
      .catch(err=>({stdout:err.stdout || '',stderr:err.stderr || ''}));
    // OpenAI and JoyCode have independent sessions; never return either identity to the browser.
    const line = (status.stdout+'\n'+status.stderr).replace(/\x1b\[[0-9;]*m/g,'').split(/\r?\n/).find(l=>/JoyCode/i.test(l) && /logged in|已登录|未登录/i.test(l));
    if (!line) return 'unknown';
    return /not logged in|未登录/i.test(line) ? 'signed-out' : 'signed-in';
  } finally { await fs.promises.rm(cwd,{recursive:true,force:true}); }
}
