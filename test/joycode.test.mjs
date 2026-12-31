import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { AI_AGENTS, detectAvailableAgents, resolveAgent } from '../src/config.mjs';
import { joyEnv, managedJoyCode } from '../src/joycode.mjs';
import { start } from '../src/server.mjs';
import { getDataDir, setDataDir } from '../src/store.mjs';

const joy = AI_AGENTS.find(a=>a.id==='joycode');
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'wp-joy-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('只传递 CLI 所需环境，不转发模型密钥或 npm 凭据',()=>{
  const env = joyEnv(process.execPath);
  assert.equal(env.JOYCODE_DISABLE_TELEMETRY,'1');
  for (const name of ['API_KEY','OPENAI_API_KEY','JOYCODE_API_KEY','NPM_TOKEN','NODE_OPTIONS']) {
    assert.ok(!Object.hasOwn(env,name));
  }
});

const posix = {skip:process.platform==='win32'};
test('区分 JoyCode 桌面应用、旧会话助手、专用安装和手动指定的命令',posix,t=>{
  const home = temp(t);
  const old = process.env.HOME;
  process.env.HOME = home;
  t.after(()=>{process.env.HOME=old;});
  const app = path.join(home,'Applications/JoyCode.app/Contents/MacOS/JoyCode');
  fs.mkdirSync(path.dirname(app),{recursive:true});
  fs.writeFileSync(app,'');
  const file = path.join(home,'joycode-cli');
  fs.writeFileSync(file,'#!/usr/bin/env node\n// WorkPulse / JoyCode desktop session helper',{mode:0o700});
  const unavailable = resolveAgent(joy,{},[home]);
  assert.equal(unavailable.available,false);
  assert.match(unavailable.issue,/会话助手/);
  if (process.platform==='darwin') assert.equal(unavailable.desktopInstalled,true);
  fs.mkdirSync(path.dirname(managedJoyCode()),{recursive:true});
  fs.writeFileSync(managedJoyCode(),'#!/bin/sh\nexit 0',{mode:0o700});
  fs.writeFileSync(file,'#!/bin/sh\nexit 0');
  const managed = resolveAgent(joy);
  assert.equal(managed.managed,true);
  assert.equal(managed.command.bin,process.execPath);
  assert.ok(managed.command.args[0].endsWith('joycode-cli/bin/joycode.js'));
  const manual = resolveAgent(joy,{joycode:file});
  assert.equal(manual.managed,false);
  assert.equal(manual.path,file);
  assert.equal(detectAvailableAgents().find(a=>a.id==='joycode').command,undefined);
});

test('同源接入、独立登录状态、模拟官方通道、拒绝固定答案和无效结构',posix,async t=>{
  const dir = temp(t);
  const prev = getDataDir();
  setDataDir(dir);
  t.after(()=>setDataDir(prev));
  const bin = path.join(dir,'joycode-cli');
  const write = code=>fs.writeFileSync(bin,'#!/usr/bin/env node\n'+code,{mode:0o700});
  write("console.error('JoyCode: Not logged in\\nOpenAI: Logged in private@example.test');process.exitCode=1;");
  const server = start(0,false);
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin='http://127.0.0.1:'+server.address().port;
  const post=(action,site=origin)=>fetch(origin+'/api/joycode/'+action,{
    method:'POST',headers:{Origin:site,'Content-Type':'application/json'},
    body:JSON.stringify({agentPaths:{joycode:bin},install:false})
  });
  for (const name of ['login','connect']) assert.equal((await post(name,'https://example.test')).status,403);
  const first=await (await post('connect')).json();
  assert.equal(first.needsLogin,true);
  assert.equal(first.ok,false);
  assert.doesNotMatch(JSON.stringify(first),/private@example/);
  const base = [
    "const args=process.argv.slice(2);",
    "if (args[0]==='login') { console.log('JoyCode: Logged in\\nOpenAI: Not logged in');process.exit(0); }",
    "if (args[0]!=='exec'||!args.includes('read-only')||!args.includes('official')||args.includes('--ephemeral')||args.includes('--output-schema'))process.exit(1);",
    "const prompt=require('node:fs').readFileSync(0,'utf8');",
    "const token=prompt.match(/WP-[a-f0-9]{8}/)[0];",
    "const items=[{index:0,title:'搜索',work:'新增按钮',stage:'待验证',suggestion:''}];"
  ].join('\n');
  write(base+"console.log(JSON.stringify({overview:'固定回复',items}));");
  const invalid = await (await post('connect')).json();
  assert.equal(invalid.ok,false);
  assert.match(invalid.message,/未通过校验/);
  write(base+"console.log(JSON.stringify({overview:token,items:[]}));");
  assert.equal((await (await post('connect')).json()).ok,false);
  write(base+"console.log(JSON.stringify({overview:token,items}));");
  assert.equal((await (await post('login')).json()).ok,true);
  assert.equal((await (await post('connect')).json()).ok,true);
  assert.equal(fs.existsSync(path.join(dir,'reports')),false);
  assert.equal(fs.existsSync(path.join(dir,'state.json')),false);
});
