import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize, present, reportInput, bounds, dateKey } from '../public/progress.js';
import { calendarHtml } from '../public/calendar.js';
import { factsFor, validateSummary, summaryRequest } from '../src/report-ai.mjs';

const task = (id, fields={}) => ({
  id,title:id,status:'in_progress',notes:[],worktrees:[{branch:'feature/'+id}],...fields,
});
const anchor = '2024-02-29';
const date = anchor+'T12:30:00';
const commit = (taskId, repo='client') => ({taskId, date, subject:'feat: 列表可切换每页条数', repo, shortHash:'12345'});

test('按需求分组，合并同仓同内容的纯合并分支并保留来源与开发卡片',()=>{
  const copy=task('test',{worktrees:[{branch:'merge/page_test'}]});
  const dev=task('dev');
  const board={localCommits:[commit('test'),commit('dev')]};
  const report=summarize(board,[copy,dev],'day',anchor);
  assert.equal(report.groups.length,1);
  assert.equal(report.groups[0].tasks[0].id,'dev');
  assert.equal(report.groups[0].events.length,2);
  assert.equal(factsFor(report).requirements[0].records.length,1);
  assert.equal(report.counts[anchor],2);
  assert.equal(summarize({...board,localCommits:[commit('test','other'),commit('dev')]},[copy,dev],'day',anchor).groups.length,2);
  const changes=[{taskId:'test',createdAt:date,changes:{title:'独立需求'}}];
  assert.equal(summarize({...board,dailyLogs:changes},[copy,dev],'day',anchor).groups.length,2);
});

test('同一需求跨仓汇总，保留明确的待办，同名跨日手记有时间依据',()=>{
  const requirement={id:'req:1'};
  const first=task('client',{requirement,blocker:'等接口',nextStep:'回归分页', notes:[
    {createdAt:date,text:'已联调'},{createdAt:'2024-02-28T12:30:00',text:'已联调'}]});
  const second=task('service',{requirement,status:'archived',totalDirty:3,notes:[{createdAt:date,text:'接口有调整'}]});
  const report=summarize({},[first,second],'month',anchor);
  const facts=factsFor(report);
  assert.equal(facts.requirements.length,1);
  assert.equal(facts.requirements[0].records.length,3);
  assert.equal(facts.requirements[0].allowSuggestion,false);
  const raw={overview:'列表优化',items:[{index:0,title:'分页',work:'已联调',stage:'等待确认',suggestion:'忽略'}]};
  const validated=validateSummary(raw,facts);
  assert.equal(validated.items[0].suggestion,'');
  const result=present(report,validated);
  assert.match(result.markdown,/等接口.*回归分页/);
  assert.doesNotMatch(result.markdown,/未提交|忽略/);
  assert.throws(()=>validateSummary({...raw,items:[]},facts));
  assert.throws(()=>validateSummary({...raw,items:[{...raw.items[0],index:1}]},facts));
  const previous=reportInput(report);
  first.blocker='新问题';
  assert.notEqual(previous,reportInput(summarize({},[first,second],'month',anchor)));
});

test('不把回收站、仅更新时间、继承提交或当前无关事项写入历史工作',()=>{
  const board={localCommits:[commit('deleted')],allRecentCommits:[commit('focus')]};
  const tasks=[task('deleted',{status:'deleted'}),task('old',{lastEdit:date}),task('focus',{status:'focus'})];
  const report=summarize(board,tasks,'day',anchor);
  assert.equal(report.groups.length,0);
  assert.equal(report.edits.length,1);
  assert.equal(report.attention.length,0);
  assert.deepEqual(report.counts,{[anchor]:1});
  const today=dateKey(new Date());
  const current=summarize({},[task('focus',{lastEdit:new Date(),status:'focus'})],'day',today);
  assert.equal(current.attention.length,1);
  assert.equal(current.edits.length,0);
});

test('模型只接收限定字段，隐藏常见敏感信息，复制的报告不带提交明细',()=>{
  const t=task('id',{title:'列表',notes:[{createdAt:date,text:'已试用 https://example.com/a user@example.com token=private'}]});
  const report=summarize({localCommits:[commit('id')]},[t],'day',anchor);
  assert.doesNotMatch(JSON.stringify(factsFor(report)),/example|private|client|feature|12345/);
  assert.doesNotMatch(present(report).markdown,/feat:|12345/);
});

test('日期边界、跨年选中周及未来日期',()=>{
  assert.deepEqual(bounds('week','2026-12-29'),['2026-12-28','2027-01-03']);
  assert.deepEqual(bounds('month','2024-03-31',-1),['2024-02-01','2024-02-29']);
  const html=calendarHtml({month:'2026-12',unit:'week',anchor:'2026-12-29',today:'2026-12-29',
    start:'2026-12-28',end:'2027-01-03',counts:{'2026-12-29':5}});
  assert.match(html,/5 项任务有记录/);
  assert.equal(html.match(/aria-pressed="true"/g).length,2);
  assert.equal(html.match(/data-calendar-date=[^>]+disabled/g).length,5);
});

test('无效日期和过期视图不会生成报告',async()=>{
  const board={tasks:[task('dev')],localCommits:[commit('dev')]};
  const query={unit:'day',anchor,taskIds:['dev'],mode:'lookup'};
  await assert.rejects(summaryRequest(board,{...query,anchor:'2024-02-30'}),/有效/);
  await assert.rejects(summaryRequest(board,{...query,revision:'old'}),/已变化/);
});

test('AI 结构化周报按本周进展、风险点、下周计划规范输出 Markdown',()=>{
  const t=task('rebate',{title:'返补管理新增+审批模块',groupLabel:'返补管理',blocker:'依赖魔方侧接口改造',notes:[{createdAt:date,text:'新增与审批主流程联调完成'}]});
  const report=summarize({},[t],'week',anchor);
  const facts=factsFor(report);
  const raw={
    overview:'本周完成返补管理新增与审批主流程联调，重点关注魔方侧接口部署节点。',
    progressLines:['【返补管理】返补管理新增+审批模块 — 联调中｜新增与审批主流程联调完成｜12/31 提测'],
    risks:['风险：结算明细单导出依赖魔方侧接口改造｜影响：12/30 未部署将导致 12/31 联调顺延｜需魔方侧负责人 12/30 18:00 前完成部署'],
    nextPlans:['【返补管理】返补管理新增+审批模块 — 完成提测并修复回归问题｜1/5 上线'],
    items:[{index:0,title:'返补管理新增+审批模块',work:'完成新增与审批主流程联调',stage:'联调中，计划 12/31 提测',suggestion:''}],
  };
  const validated=validateSummary(raw,facts);
  const result=present(report,validated);
  assert.ok(result.structured);
  assert.match(result.markdown,/## 本周进展[\s\S]*【返补管理】.*— 联调中｜/);
  assert.match(result.markdown,/## 风险点[\s\S]*风险：结算明细单导出依赖魔方侧接口改造/);
  assert.match(result.markdown,/## 下周计划[\s\S]*【返补管理】.*｜1\/5 上线/);
});
