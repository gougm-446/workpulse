export const periods = {
  day: ['日进展', '今天', '日报'],
  week: ['周进展', '本周', '周报'],
  month: ['月进展', '本月', '月报'],
};

export function dateKey(d) {
  return [String(d.getFullYear()).padStart(4,'0'), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-');
}

export function bounds(unit, anchor, offset = 0) {
  const first = new Date(anchor + 'T12:00:00');
  if (unit === 'month') first.setMonth(first.getMonth() + offset, 1);
  else if (unit === 'week') first.setDate(first.getDate() - (first.getDay()+6)%7 + offset*7);
  else first.setDate(first.getDate() + offset);
  const last = new Date(first);
  if (unit === 'month') last.setMonth(first.getMonth()+1, 0);
  if (unit === 'week') last.setDate(first.getDate()+6);
  return [dateKey(first), dateKey(last)];
}

export const statuses = { focus:'当前主线', in_progress:'推进中', waiting:'等待评审 / 外部', done:'已收尾', archived:'已归档', stale:'已搁置' };
const active = (t) => ['focus','in_progress','waiting'].includes(t.status);
const unique = list => [...new Set(list.filter(Boolean))];

function describe(changes) {
  const lines = [];
  if (changes.status) lines.push('状态改为「' + (statuses[changes.status] || changes.status) + '」');
  if ('blocker' in changes) lines.push(changes.blocker ? '遇到卡点 · ' + changes.blocker : '已清除卡点');
  if ('nextStep' in changes) lines.push(changes.nextStep ? '下一步 · ' + changes.nextStep : '已清除下一步');
  if ('title' in changes) lines.push(changes.title ? '更名为「' + changes.title + '」' : '恢复自动标题');
  if ('category' in changes) lines.push('调整任务分类');
  return lines.join(' · ') || '仅记录了更新时间';
}

function collectEvents(board, tasks) {
  const all = new Map(tasks.map(t => [t.id, []]));
  function add(id, iso, type, text, extra = {}) {
    if (!all.has(id) || !iso) return;
    const at = new Date(iso);
    if (!Number.isFinite(+at)) return;
    all.get(id).push({ at, day:dateKey(at), type, text, ...extra });
  }
  // Collapse only the status field on a copy. Keep other edits and the stored journal intact.
  const logged = new Set();
  const last = new Map();
  const logs = (board.dailyLogs || []).filter(e=>all.has(e.taskId) && e.changes && Number.isFinite(Date.parse(e.createdAt)))
    .map(e=>({...e,changes:{...e.changes}})).sort((a,b)=>Date.parse(a.createdAt)-Date.parse(b.createdAt));
  for (const e of logs) {
    logged.add(e.taskId);
    if (e.changes.status === 'deleted') { last.delete(e.taskId); continue; }
    if (!e.changes.status) continue;
    const prev = last.get(e.taskId);
    if (prev && Date.parse(e.createdAt)-Date.parse(prev.createdAt) <= 600000 &&
        dateKey(new Date(e.createdAt)) === dateKey(new Date(prev.createdAt))) {
      delete prev.changes.status;
      prev.folded = true;
    }
    last.set(e.taskId,e);
  }
  for (const e of logs) {
    if (e.changes.status === 'deleted') continue;
    const unknown = !Object.keys(e.changes).length;
    if (!unknown || !e.folded) add(e.taskId,e.createdAt,'任务更新',describe(e.changes),{unknown,statusOnly:!!e.changes.status && Object.keys(e.changes).length===1});
  }
  for (const t of tasks) {
    add(t.id, t.createdAt, '任务更新', '新建任务');
    if (!logged.has(t.id) && t.lastEdit !== t.createdAt) {
      add(t.id, t.lastEdit, '任务更新', '仅记录了更新时间', {unknown:true});
    }
    for (const n of t.notes) add(t.id, n.createdAt, '手记', n.text);
  }
  const seen = new Set();
  for (const c of board.localCommits || []) {
    if (!all.has(c.taskId) || (c.hash && seen.has(c.hash))) continue;
    if (c.hash) seen.add(c.hash);
    add(c.taskId, c.date, '提交', c.subject, {repo:c.repo, hash:c.shortHash, branch:c.branch});
  }
  return all;
}

// Keep unrelated tasks separate. Fold a merge-only copy into its one matching
// development task only when all its changes have the same repo and subject.
function groupRequirements(rows) {
  const owners = new Map();
  const commits = row => row.events.filter(e => e.type === '提交');
  const key = e => JSON.stringify([e.repo,e.text]);
  const mergeOnly = task => !task.requirement && !task.isManual &&
    task.worktrees.length && task.worktrees.every(w => /^merge[/_-]/i.test(w.branch));
  for (const row of rows) {
    if (mergeOnly(row.task)) continue;
    for (const event of commits(row)) {
      if (!owners.has(key(event))) owners.set(key(event), new Set());
      owners.get(key(event)).add(row);
    }
  }
  const groups = new Map();
  for (const row of rows) {
    let owner = row;
    if (!row.task.groupLabel && mergeOnly(row.task) && !row.task.blocker && !row.task.nextStep &&
        row.events.every(e => e.type === '提交' || e.unknown || e.statusOnly)) {
      const matches = commits(row).map(e => owners.get(key(e)));
      const candidate = matches[0]?.values().next().value;
      if (candidate && matches.every(set => set?.size === 1 && set.has(candidate))) owner = candidate;
    }
    const id = owner.task.groupLabel ? 'label:'+owner.task.groupLabel : owner.task.requirement?.id || owner.task.id;
    if (!groups.has(id)) groups.set(id, {title:owner.task.groupLabel || owner.task.title, tasks:[], events:[]});
    const group = groups.get(id);
    if (owner === row && group.tasks.length && mergeOnly(group.tasks[0])) group.tasks.unshift(row.task);
    else group.tasks.push(row.task);
    group.events.push(...row.events);
  }
  for (const group of groups.values()) {
    group.events.sort((a,b) => b.at-a.at);
    group.status = unique(group.tasks.map(t => statuses[t.status])).join(' / ');
    group.next = unique(group.tasks.filter(active).map(t => t.nextStep));
    group.blocks = unique(group.tasks.filter(active).map(t => t.blocker));
    group.open = group.tasks.some(active);
    group.dirty = group.tasks.filter(active).reduce((s,t) => s+(t.totalDirty || 0),0);
    group.unpushed = group.tasks.filter(active).reduce((s,t) => s+(t.totalUnpushed || 0),0);
  }
  return [...groups.values()].sort((a,b) => b.events[0].at-a.events[0].at);
}

export function summarize(board, tasks, unit, anchor) {
  const [start,end] = bounds(unit,anchor);
  const range = start === end ? start : start + ' — ' + end;
  const eligible = tasks.filter(t => t.status !== 'deleted');
  const records = collectEvents(board, eligible);
  const counts = {};
  const rows = [];
  const totals = { '任务更新':0, '手记':0, '提交':0 };
  for (const task of eligible) {
    const all = records.get(task.id);
    for (const day of new Set(all.map(e => e.day))) counts[day] = (counts[day] || 0) + 1;
    const events = all.filter(e => e.day >= start && e.day <= end);
    if (!events.length) continue;
    for (const e of events) totals[e.type]++;
    rows.push({ task,events });
  }
  const allGroups = groupRequirements(rows);
  const groups = allGroups.filter(g => g.events.some(e => !e.unknown && !e.statusOnly));
  const adjustments = allGroups.filter(g => g.events.some(e=>e.statusOnly) &&
    g.events.every(e=>e.unknown || e.statusOnly));
  const today = dateKey(new Date());
  const current = start <= today && end >= today;
  const included = new Set(groups.flatMap(g => g.tasks.map(t => t.id)));
  const attention = current ? eligible.filter(t => active(t) && !included.has(t.id) &&
    (t.nextStep || t.blocker || t.status === 'focus' || t.status === 'waiting' || t.totalDirty || t.totalUnpushed)) : [];
  const tracked = new Set(attention.map(t=>t.id));
  const edits = allGroups.filter(g => g.events.every(e => e.unknown) && !g.tasks.every(t => tracked.has(t.id)));
  return {unit,start,end,range,groups,edits,adjustments,counts,totals,attention,current,taskCount:rows.length};
}

// Compare what is visible with the current server data before asking the model.
export function reportInput(report) {
  return JSON.stringify([report.unit, report.range, report.current, report.groups.map(g => [
    g.tasks.map(t => [t.id,t.title,t.groupLabel,t.status,t.nextStep,t.blocker,t.totalDirty,t.totalUnpushed]),
    g.events.map(e => [e.type,e.at,e.text,e.repo,e.hash]),
  ])]);
}

export function outstanding(t) {
  return [t.blocker && '卡点 · '+t.blocker, t.nextStep, t.totalDirty && t.totalDirty+' 处本地改动未提交',
    t.totalUnpushed && t.totalUnpushed+' 个提交未推送'].filter(Boolean).join('；') || '尚未填写下一步';
}

export function pending(group) {
  const items = [...group.blocks.map(s=>'卡点 · '+s), ...group.next];
  if (group.open && group.dirty) items.push(group.dirty+' 处本地改动未提交');
  if (group.open && group.unpushed) items.push(group.unpushed+' 个提交未推送');
  return items.join('；');
}

// This digest stays available offline and is explicitly labelled as non-AI.
function localWork(group) {
  const notes = group.events.filter(e => e.type === '手记');
  const commits = unique(group.events.filter(e => e.type === '提交').map(
    e => e.text.replace(/^[a-z]+(?:\([^)]*\))?!?[:：]\s*/i,'')));
  const changes = group.events.filter(e => e.type === '任务更新' && !e.unknown && !e.statusOnly);
  const topics = unique([notes[0]?.text, ...commits, !notes.length && !commits.length && changes[0]?.text]);
  return topics.slice(0,2).join('；') + (topics.length > 2 ? ' 等' : '');
}

const SECTION_TITLES = {
  day: { progress: '今日进展', plan: '明日计划' },
  week: { progress: '本周进展', plan: '下周计划' },
  month: { progress: '本月进展', plan: '下月计划' },
};

export function present(report, ai) {
  const items = report.groups.map((g,index) => {
    const entry = ai?.items.find(item => item.index === index);
    const todo = pending(g);
    const suggestion = !todo && g.open && entry?.suggestion;
    return {
      title:entry?.title || g.title,
      work:entry?.work || localWork(g),
      status:g.status, stage:entry?.stage || '',
      todo:todo || (suggestion ? 'AI 建议 · '+suggestion : '暂无记录'),
      group:g,
    };
  });
  // Keep source order within a priority, including multiple items with identical dates.
  const priority = ({group}) => group.blocks.length ? 0 :
    group.tasks.some(t=>t.status==='focus') ? 1 : group.open ? 2 : 3;
  items.sort((a,b)=>priority(a)-priority(b));
  const overview = ai?.overview || '';
  const hasStructured = Boolean(ai?.progressLines?.length || ai?.risks?.length || ai?.nextPlans?.length);
  const titles = SECTION_TITLES[report.unit] || SECTION_TITLES.week;
  const structured = hasStructured ? {
    progressTitle: titles.progress,
    planTitle: titles.plan,
    progressLines: ai.progressLines || [],
    risks: ai.risks?.length ? ai.risks : ['无'],
    nextPlans: ai.nextPlans || [],
  } : null;

  const lines = [];
  if (structured) {
    lines.push(`## ${structured.progressTitle}`);
    if (structured.progressLines.length) {
      lines.push(...structured.progressLines.map(l => `- ${l}`));
    } else {
      lines.push('- 无');
    }
    lines.push('', '## 风险点');
    lines.push(...structured.risks.map(l => (l === '无' ? '无' : `- ${l}`)));
    lines.push('', `## ${structured.planTitle}`);
    if (structured.nextPlans.length) {
      lines.push(...structured.nextPlans.map(l => `- ${l}`));
    } else {
      lines.push('- 无');
    }
  } else {
    lines.push('## 工作'+periods[report.unit][2]+' · '+report.range);
    if (overview) lines.push('',overview);
    for (const item of items) {
      lines.push('', '### '+item.title, '- 本期工作　'+item.work,
        '- 当前进展　'+[item.status,item.stage].filter(Boolean).join(' · '), '- 待处理　'+item.todo);
    }
    if (report.attention.length) {
      lines.push('', '### 其他当前关注（不计入本期成果）',
        ...report.attention.map(t => '- '+t.title+'　'+outstanding(t)));
    }
    if (!items.length && report.adjustments.length) {
      lines.push('', '### 状态调整', ...report.adjustments.map(g => '- '+g.title+'　'+g.events.find(e=>e.statusOnly).text));
    }
    if (!items.length && !report.attention.length && report.edits.length) {
      lines.push('', '### 仅有更新时间，具体内容未记录', ...report.edits.map(g => '- '+g.title+'（当前 · '+g.status+'）'));
    }
  }
  return {items,overview,structured,markdown:lines.join('\n')};
}
