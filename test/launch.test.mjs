import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AI_AGENTS, resolveAgent, agentPaths } from '../src/config.mjs';
import { generate } from '../src/report-ai.mjs';
import { version } from '../src/install.mjs';

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'wp-launch-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

const posix = {skip:process.platform==='win32'};
test('用户安装保留数据，可重复运行，已有同名命令不会被覆盖',posix,t=>{
  const home = temp(t);
  const bin = path.join(home,'.local/bin');
  const cmd = path.join(bin,'workpulse');
  const env = {HOME:home,PATH:bin+path.delimiter+path.dirname(process.execPath)+':/usr/bin:/bin'};
  const state = path.join(home,'.workpulse/state.json');
  fs.mkdirSync(path.dirname(state));
  fs.writeFileSync(state,'{}');
  const install = ()=>execFileSync(process.execPath,['--input-type=module','-e',"import {install} from './src/install.mjs'; install()"],{env,stdio:'pipe'});
  install();
  install();
  assert.equal(execFileSync(cmd,['--version'],{env,encoding:'utf8'}).trim(),version);
  assert.equal(fs.readFileSync(state,'utf8'),'{}');
  fs.writeFileSync(cmd,'existing');
  assert.throws(install,/已有同名命令/);
  assert.equal(fs.readFileSync(cmd,'utf8'),'existing');
});

test('失效链接、IDE 和真正的 CLI 可区分，手动路径优先且报表实际调用同一命令',posix,async t=>{
  const home = temp(t);
  const bad = path.join(home,'joycode');
  fs.symlinkSync(path.join(home,'missing'),bad);
  const meta = AI_AGENTS[0];
  assert.match(resolveAgent(meta,{},[home]).issue,/失效/);
  const editor = path.join(home,'JoyCode IDE.app/Contents/Resources/app/bin');
  fs.mkdirSync(editor,{recursive:true});
  fs.writeFileSync(path.join(editor,'joycode'),'#!/bin/sh\nexit 1',{mode:0o755});
  assert.match(resolveAgent(meta,{},[editor]).issue,/IDE/);
  const good = path.join(home,'tools with spaces','joycode-cli');
  fs.mkdirSync(path.dirname(good));
  fs.writeFileSync(good,'#!/bin/sh\n[ "$1" = exec ] || exit 1\ncat >/dev/null\necho \x27{"overview":"fixture","items":[]}\x27\n',{mode:0o755});
  assert.equal(resolveAgent(meta,{},[home,editor,path.dirname(good)]).path,good);
  assert.equal(resolveAgent(meta,{joycode:bad},[path.dirname(good)]).available,false);
  assert.throws(()=>agentPaths({joycode:'joycode --help'}));
  const result = await generate({requirements:[]},'joycode',{joycode:good});
  assert.equal(result.overview,'fixture');
});

test('Antigravity 检测 agy，报告使用受限的单次打印模式',posix,async t=>{
  const home = temp(t);
  const file = path.join(home,'agy');
  fs.writeFileSync(file,`#!/usr/bin/env node
const args = process.argv.slice(2);
if (!args.includes('--sandbox') || !args.includes('--disable-slash-commands') ||
    !args.some(a=>a.startsWith('--print=') && a.includes('requirements'))) process.exit(1);
console.log(JSON.stringify({overview:'ok',items:[]}));`,{mode:0o755});
  const meta = AI_AGENTS.find(a=>a.id==='antigravity');
  assert.equal(resolveAgent(meta,{},[home]).path,file);
  assert.throws(()=>agentPaths({antigravity:path.join(home,'antigravity')}));
  assert.equal((await generate({requirements:[]},meta.id,{antigravity:file})).overview,'ok');
});
