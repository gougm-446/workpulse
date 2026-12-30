import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { branchActivity } from '../src/scanner.mjs';
import { summarize, present } from '../public/progress.js';
import { factsFor } from '../src/report-ai.mjs';

test('branch history excludes a merge and its imported commits, even after the base catches up', t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wp-git-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-C',dir,'-c','commit.gpgSign=false','-c','core.hooksPath=/dev/null',...args],{stdio:'pipe'});
  git('init','-b','master');
  git('config','user.email','owner@example.test');
  git('config','user.name','Owner');
  git('commit','--allow-empty','-m','base');
  git('checkout','-b','previous');
  git('commit','--allow-empty','-m','feat: inherited');
  git('checkout','-b','feature/page');
  assert.deepEqual(branchActivity(dir,'feature/page','demo','feature'),[]);
  git('commit','--allow-empty','-m','feat: page');
  git('checkout','master');
  git('commit','--allow-empty','--author=Other <other@example.test>','-m','feat: unrelated');
  git('commit','--allow-empty','-m','Merge request #5');
  git('update-ref','refs/remotes/origin/master','HEAD');
  git('checkout','feature/page');
  git('merge','--no-ff','origin/master','-m',"Merge remote-tracking branch 'origin/master'");
  const scan=()=>branchActivity(dir,'feature/page','demo','feature').map(c=>c.subject);
  assert.deepEqual(scan(),['feat: page']);
  git('update-ref','refs/remotes/origin/master','HEAD');
  assert.deepEqual(scan(),['feat: page']);
  assert.deepEqual(branchActivity(dir,'DETACHED','demo','feature'),[]);
});

const day='2026-12-29';
const at=m=>day+'T10:'+m+':00';
const task=id=>({id,title:id,notes:[],status:'done',worktrees:[]});
test('ten-minute status bursts preserve other fields and original journal, and never replace work',()=>{
  const dailyLogs=['archived','done','in_progress','waiting'].map((status,i)=>({
    taskId:'a',createdAt:at(['01','03','06','20'][i]),changes:{status},
  }));
  dailyLogs[0].changes.blocker='依赖';
  const c={hash:'abc',shortHash:'abc',taskId:'a',date:at('05'),subject:'feat: 分页',repo:'pc'};
  const board={dailyLogs,localCommits:[c,{...c,taskId:'b'}]};
  for (const unit of ['day','week','month']) {
    const report=summarize(board,[task('a'),task('b')],unit,day);
    assert.equal(report.groups.length,1);
    assert.equal(report.totals['提交'],1);
    assert.equal(report.groups[0].events.filter(e=>e.statusOnly).length,2);
    assert.equal(present(report).items[0].work,'分页');
    assert.doesNotMatch(JSON.stringify(factsFor(report)),/状态改为/);
    assert.match(JSON.stringify(factsFor(report)),/依赖/);
  }
  assert.equal(dailyLogs[0].changes.status,'archived');
});
test('group label joins work across repos without losing notes',()=>{
  const tasks=['a','b'].map(id=>({...task(id),groupLabel:'活动页',notes:[{createdAt:at('02'),text:id}]}));
  const report=summarize({},tasks,'week',day);
  assert.equal(report.groups.length,1);
  assert.equal(factsFor(report).requirements[0].records.length,2);
});
test('pure status changes remain inspectable but do not enter AI work items',()=>{
  const board={dailyLogs:['archived','done','in_progress'].map((status,i)=>({
    taskId:'a',createdAt:at(['01','02','05'][i]),changes:{status},
  }))};
  const report=summarize(board,[task('a')],'day',day);
  assert.equal(report.adjustments[0].events.length,1);
  assert.equal(report.adjustments[0].events[0].text,'状态改为「推进中」');
  assert.equal(factsFor(report).requirements.length,0);
  assert.doesNotMatch(present(report).markdown,/本期工作/);
});
