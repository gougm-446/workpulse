import { icon, decorate, activityBars } from './visuals.js?v=1';
import { dateKey, statuses } from './progress.js?v=3';
import { initReports } from './report-view.js?v=3';

decorate();

const STATUS_OPTIONS = ['focus','in_progress','waiting','done','stale','archived'].map(key=>({key,label:statuses[key]}));
const COLUMNS = STATUS_OPTIONS.filter(s=>['in_progress','waiting','done'].includes(s.key));

let boardData = null;
let boardAbort = null;
let currentView = 'board';
let selectedTaskId = null;
let searchQuery = '';
let showStale = false;
const repoTabs = new Map(); // Recent repository links, keyed by URL.

const $ = (id) => document.getElementById(id);

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), 2200);
}

function formatRelativeTime(iso) {
  if (!iso) return '无记录';
  const d = new Date(iso);
  const now = new Date();
  const diffMs = now - d;
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 2) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return `今天 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const diffDay = Math.round((now.setHours(0, 0, 0, 0) - d.setHours(0, 0, 0, 0)) / 86400000);
  if (diffDay === 1) return '昨天';
  if (diffDay < 14) return `${diffDay} 天前`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json();
  if (res.status === 409 && !data.cancelled) {
    location.replace('/setup.html');
    throw new Error(data.error || '请先配置工作区');
  }
  if (!res.ok) throw new Error(data.error || '请求失败');
  return data;
}

function renderBoardLoading() {
  $('boardContainer').classList.remove('list-mode');
  $('filters').innerHTML = '';
  $('focusSection').innerHTML = '';
  $('statsBar').innerHTML = Array.from({ length: 4 }, () => `
    <div class="stat-card skeleton-stat" aria-hidden="true">
      <div class="sk-box sk-icon"></div>
      <div class="sk-stat-lines">
        <div class="sk-line sk-w-45"></div>
        <div class="sk-line sk-h-lg sk-w-30"></div>
      </div>
    </div>
  `).join('');

  const skCard = (lines = 2) => `
    <div class="skeleton-card" aria-hidden="true">
      <div class="sk-row-between">
        <div class="sk-line sk-h-md sk-w-70"></div>
        <div class="sk-line sk-w-18"></div>
      </div>
      <div class="sk-tags">
        <span class="sk-pill sk-w-24"></span>
        <span class="sk-pill sk-w-20"></span>
        <span class="sk-pill sk-w-18"></span>
      </div>
      <div class="sk-line sk-w-85"></div>
      ${lines > 1 ? '<div class="sk-line sk-w-60"></div>' : ''}
      <div class="sk-row-between sk-footer">
        <div class="sk-tags">
          <span class="sk-pill sk-w-22"></span>
          <span class="sk-pill sk-w-22"></span>
        </div>
        <span class="sk-pill sk-w-16"></span>
      </div>
    </div>
  `;

  $('boardContainer').innerHTML = `
    <div class="board-loading-banner" role="status" aria-live="polite">
      <div class="board-loading-left">
        <span class="board-spinner" aria-hidden="true"></span>
        <div>
          <strong>正在扫描本地仓库、Worktree 与 Agent 对话…</strong>
          <span>目录或仓库较多时可能需要数秒，完成后将自动展示看板。</span>
        </div>
      </div>
      <a href="/setup.html" class="btn btn-ghost btn-sm" data-cancel-scan>取消扫描并配置工作区</a>
    </div>
    <div class="board-columns skeleton-columns" aria-hidden="true">
      ${[3, 2, 2].map((count) => `
        <div class="column skeleton-column">
          <div class="column-header">
            <div class="sk-line sk-h-md sk-w-35"></div>
            <div class="sk-pill sk-w-16"></div>
          </div>
          <div class="card-list">${Array.from({ length: count }, (_, i) => skCard(i === 0 ? 2 : 1)).join('')}</div>
        </div>
      `).join('')}
    </div>
  `;
}

async function loadBoard(refresh = false, doFetch = false) {
  boardAbort?.abort();
  const controller = new AbortController();
  boardAbort = controller;
  try {
    if (!boardData) renderBoardLoading();
    if (doFetch) {
      $('syncRemoteBtn').lastChild.textContent = '同步中...';
      $('syncRemoteBtn').disabled = true;
    } else if (refresh) {
      $('refreshBtn').lastChild.textContent = '扫描中...';
      $('refreshBtn').disabled = true;
    }
    const qs = doFetch ? '?refresh=1&fetch=1' : refresh ? '?refresh=1' : '';
    boardData = await api(`/api/board${qs}`, {
      ...(doFetch ? { method: 'POST' } : {}),
      signal: controller.signal,
    });
    renderAll();
    if (selectedTaskId) {
      const still = boardData.tasks.find((t) => t.id === selectedTaskId);
      if (still) renderDrawer(still);
      else closeDrawer();
    }
    if (doFetch) {
      const n = boardData.fetchedRepos?.length || 0;
      showToast(`已同步 ${n} 个活跃仓库的远端分支状态`);
    } else if (refresh) {
      showToast('已重新扫描工作区与需求文档');
    }
  } catch (err) {
    if (err.name === 'AbortError' || controller.signal.aborted) return;
    showToast(`加载失败: ${err.message}`);
  } finally {
    if (boardAbort === controller) boardAbort = null;
    $('refreshBtn').lastChild.textContent = '刷新扫描';
    $('refreshBtn').disabled = false;
    $('syncRemoteBtn').lastChild.textContent = '同步远端';
    $('syncRemoteBtn').disabled = false;
  }
}

const filters = {repo:new Set(),risk:new Set(),group:new Set(),agent:new Set()};
const chipSearch = {repo:'',group:''};
const risks = {dirty:'有未提交改动',test:'test 未合',release:'release 未合',blocker:'有卡点'};
const drafts = new Map();
const savingNotes = new Set();

function unmerged(info) {
  return ['not_merged','partial'].includes(info?.state) || (info?.state==='pending_mr' && info.unmergedCount>0);
}

function matchesFilters(t) {
  const {repo,risk,group,agent}=filters;
  // Agent filter only scopes standalone Agent conversation cards; worktree/git tasks stay unaffected.
  if (agent.size && t.source==='agent' && !agent.has(t.agentLabel || t.agent)) return false;
  if (repo.size && !t.repos.some(r=>repo.has(r))) return false;
  if (group.size && !group.has(t.groupLabel)) return false;
  return !risk.size || [...risk].some(key=>{
    if (key==='blocker') return !!t.blocker?.trim();
    if (!repo.size) return key==='dirty' ? t.totalDirty>0 : unmerged(t.mergeSummary?.[key]);
    return t.worktrees.some(w=>repo.has(w.repoName) &&
      (key==='dirty' ? w.dirtyCount>0 : unmerged(w.mergeStatus?.[key])));
  });
}

function renderFilters(tasks) {
  risks.test=boardData.config.test+' 未合';
  risks.release=boardData.config.release+' 未合';
  const activeEl = document.activeElement;
  const focusedType = activeEl?.dataset?.chipSearch || '';
  const caretPos = focusedType ? activeEl.selectionStart : null;

  function row(type, label, values, scrollable = false) {
    const allNames = [...new Set([...values, ...filters[type]])];
    if (!allNames.length) return '';
    // Keep selected chips first for quick visibility
    allNames.sort((a, b) => {
      const sa = filters[type].has(a) ? 0 : 1;
      const sb = filters[type].has(b) ? 0 : 1;
      if (sa !== sb) return sa - sb;
      return type === 'risk' ? 0 : a.localeCompare(b, 'zh-CN');
    });
    const showSearch = scrollable && allNames.length > 6;
    const q = showSearch ? (chipSearch[type] || '').trim().toLowerCase() : '';
    const visible = q
      ? allNames.filter((v) => filters[type].has(v) || v.toLowerCase().includes(q))
      : allNames;
    const countBadge = scrollable && allNames.length > 6 ? `<em class="chip-count">${allNames.length}</em>` : '';
    const searchHtml = showSearch
      ? `<label class="chip-search-wrap">
          <input type="search" class="chip-search" data-chip-search="${type}" value="${escapeHtml(chipSearch[type] || '')}" placeholder="搜${label}…" aria-label="搜索${label}" autocomplete="off">
          ${chipSearch[type] ? `<button type="button" class="chip-search-clear" data-clear-chip-search="${type}" aria-label="清空">×</button>` : ''}
        </label>`
      : '';
    const buttons = visible.length
      ? visible.map((value) =>
          `<button type="button" data-filter="${type}" value="${escapeHtml(value)}" aria-pressed="${filters[type].has(value)}">${escapeHtml(type === 'risk' ? risks[value] : value)}</button>`
        ).join('')
      : `<span class="chip-empty">无匹配${label}</span>`;
    return `<div class="chip-row ${scrollable ? 'is-scroll' : ''}">
      <span class="chip-label">${icon(type === 'repo' ? 'repo' : type === 'group' ? 'branch' : 'filter', 14)}${label}${countBadge}</span>
      ${searchHtml}
      ${scrollable ? `<div class="chip-track-shell">
        <button type="button" class="chip-nav chip-nav-prev" data-scroll-chips="-1" aria-label="向左滚动${label}" title="向左滚动">‹</button>
        <div class="chip-track">${buttons}</div>
        <button type="button" class="chip-nav chip-nav-next" data-scroll-chips="1" aria-label="向右滚动${label}" title="向右滚动">›</button>
      </div>` : `<div class="chip-track">${buttons}</div>`}
    </div>`;
  }

  const available = tasks.filter(t => t.status !== 'deleted' && (showStale || !['stale', 'archived'].includes(t.status)));
  const agentNames = available.filter(t => t.source === 'agent').map(t => t.agentLabel || t.agent).filter(Boolean);
  const repoRow = row('repo', '仓库', available.flatMap(t => t.repos), true);
  const groupRow = row('group', '需求组', available.map(t => t.groupLabel).filter(Boolean), true);
  const agentRow = row('agent', 'Agent 对话', agentNames, false);
  const riskRow = row('risk', '关注', Object.keys(risks), false);
  const hasActive = Object.values(filters).some(set => set.size);
  const secondary = [agentRow, riskRow].filter(Boolean).join('');

  $('filters').innerHTML =
    repoRow +
    groupRow +
    (secondary || hasActive
      ? `<div class="filter-secondary-row">${secondary}${hasActive ? '<button type="button" data-clear-chips>重置筛选</button>' : ''}</div>`
      : '');

  if (focusedType) {
    const input = $('filters').querySelector(`input[data-chip-search="${focusedType}"]`);
    if (input) {
      input.focus();
      if (caretPos != null) input.setSelectionRange(caretPos, caretPos);
    }
  }
}

$('filters').addEventListener('input', (e) => {
  const input = e.target.closest('input[data-chip-search]');
  if (!input) return;
  chipSearch[input.dataset.chipSearch] = input.value;
  renderFilters(boardData.tasks);
});

$('filters').addEventListener('wheel', (e) => {
  const track = e.target.closest('.chip-row.is-scroll .chip-track');
  if (!track || track.scrollWidth <= track.clientWidth) return;
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
    e.preventDefault();
    track.scrollLeft += e.deltaY;
  }
}, { passive: false });

$('filters').onclick=e=>{
  const nav = e.target.closest('button[data-scroll-chips]');
  if (nav) {
    const track = nav.closest('.chip-track-shell')?.querySelector('.chip-track');
    if (track) track.scrollBy({ left: Number(nav.dataset.scrollChips) * 260, behavior: 'smooth' });
    return;
  }
  const clearSearch = e.target.closest('button[data-clear-chip-search]');
  if (clearSearch) {
    chipSearch[clearSearch.dataset.clearChipSearch] = '';
    renderFilters(boardData.tasks);
    return;
  }
  const button=e.target.closest('button');
  if (!button) return;
  const set=filters[button.dataset.filter];
  if (set) set.has(button.value)?set.delete(button.value):set.add(button.value);
  else {
    Object.values(filters).forEach(s=>s.clear());
    chipSearch.repo = '';
    chipSearch.group = '';
  }
  renderAll();
};

function workOptions(task,kind) {
  const compare=['test','release'].includes(kind);
  const opts = task.worktrees.flatMap(w=>{
    const label=w.repoName+' · '+w.branch;
    const canSubmit = w.canSubmitCode !== false && Boolean(w.links?.repoUrl);
    const mrUrl = canSubmit ? (w.links?.mrCreateUrl || w.links?.mrListUrl || w.links?.repoUrl || '') : '';
    const copyBranch=branchLabel(w) ? w.branch : '';
    if (kind==='folder') return [{label,path:w.path}];
    if (!canSubmit) return [];
    if (!compare) return mrUrl ? [{label,url:mrUrl,copyBranch}] : [];
    if (!unmerged(w.mergeStatus?.[kind]) || w.branch===kind || w.branch==='DETACHED') return [];
    const target=boardData.config[kind];
    return [{label:label+' → '+target,url:mrUrl,copyBranch,
      copy:w.repoName+' · '+w.branch+' → '+target}];
  });
  if (kind==='folder' && !opts.length && task.agentCwd) {
    const dirName = task.agentCwd.split(/[/\\]/).filter(Boolean).pop() || task.agentCwd;
    opts.push({label: (task.agentLabel || 'Agent') + ' · ' + dirName, path: task.agentCwd});
  }
  return opts;
}

function workLink(option,label,cls,mark='') {
  if (option.url) return repoLink(option.url,option.label,label,cls,mark,option.copyBranch||'');
  const attr=option.path?'data-open-path':'data-copy-merge';
  return `<button class="${cls}" ${attr}="${escapeHtml(option.path||option.copy)}"
    title="${escapeHtml(option.path || '复制合并信息 '+option.copy)}">${mark}${escapeHtml(label)}</button>`;
}

function workAction(task,kind,label,cls='quick-action') {
  const options=workOptions(task,kind);
  if (!options.length) return '';
  const mark=kind==='folder'||kind==='mr'?icon(kind,14):'';
  if (options.length===1) return workLink(options[0],label,cls,mark);
  return `<button class="${cls}" data-work="${kind}" data-owner="${escapeHtml(task.id)}" title="选择仓库和分支">${mark}${label} ▾</button>`;
}

function showWorkOptions(button) {
  const task=boardData.tasks.find(t=>t.id===button.dataset.owner);
  const kind=button.dataset.work;
  $('workTitle').textContent=({folder:'打开工作目录',mr:'选择提 MR 的分支'})[kind] || '对比目标分支 '+kind;
  $('workOptions').innerHTML=workOptions(task,kind).map(o=>workLink(o,o.label,'work-option')).join('');
  $('workDialog').showModal();
}

function quickNote(t) {
  const id=escapeHtml(t.id);
  return `<form class="quick-note" data-note="${id}" ${drafts.has(t.id)?'':'hidden'}>
    <input class="text-input" aria-label="速记进度" placeholder="记录进度，回车保存" required
      value="${escapeHtml(drafts.get(t.id)||'')}" ${savingNotes.has(t.id)?'disabled':''}>
    <button class="btn btn-primary btn-sm" ${savingNotes.has(t.id)?'disabled':''}>保存</button>
    <button type="button" class="icon-btn" data-cancel-note aria-label="取消速记">×</button>
  </form>`;
}

function cancelNote(form) {
  if (savingNotes.has(form.dataset.note)) return;
  drafts.delete(form.dataset.note);
  form.reset();
  form.querySelector('input').value='';
  form.hidden=true;
}

document.addEventListener('input',e=>{
  if (e.target.closest('.quick-note')) drafts.set(e.target.form.dataset.note,e.target.value);
});

document.addEventListener('submit',async e=>{
  const form=e.target.closest('.quick-note');
  if (!form) return;
  e.preventDefault();
  const taskId=form.dataset.note;
  const text=form.querySelector('input').value.trim();
  if (!text || savingNotes.has(taskId)) return;
  savingNotes.add(taskId);
  for(const field of form.elements) field.disabled=true;
  try {
    const res=await api('/api/notes',{method:'POST',body:JSON.stringify({taskId,text})});
    boardData=res.board;
    drafts.delete(taskId);
    renderAll();
    showToast('已记录一条进度');
  } catch(err) {
    showToast('速记失败 · '+err.message);
  } finally {
    savingNotes.delete(taskId);
    for (const f of document.querySelectorAll('.quick-note')) {
      if (f.dataset.note===taskId) for(const field of f.elements) field.disabled=false;
    }
  }
});

function filterTasks(tasks) {
  const q = searchQuery.trim().toLowerCase();
  if (!q) return tasks;
  return tasks.filter((t) => {
    const hay = [
      t.title,
      t.groupLabel,
      t.nextStep,
      t.blocker,
      ...t.repos,
      ...t.worktrees.map((w) => w.branch),
      t.agentLabel,
      t.agentCwd,
      ...(t.agentSessions || []).map((s) => s.title),
      t.requirement?.title || '',
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });
}

function renderAll() {
  if (!boardData) return;
  const scanTime = new Date(boardData.scannedAt).toLocaleTimeString('zh-CN', { hour12: false });
  $('scanMeta').textContent = `上次扫描 ${scanTime}`;

  const searched = filterTasks(boardData.tasks);
  if (reports.active) return reports.render(boardData,searched);
  renderFilters(boardData.tasks);
  const allFiltered=searched.filter(matchesFilters);
  const visibleIds = new Set(allFiltered.filter(t=>t.status !== 'deleted' && (showStale || !['archived','stale'].includes(t.status))).map(t=>t.id));
  const noMatches = !visibleIds.size && (searchQuery.trim() || Object.values(filters).some(set=>set.size));
  $('noMatches').hidden=!noMatches;
  const activity = activityBars(boardData.localCommits || [],visibleIds,dateKey);

  const focusList = allFiltered.filter((t) => t.status === 'focus');
  const inProgressList = allFiltered.filter((t) => t.status === 'in_progress');
  const waitingList = allFiltered.filter((t) => t.status === 'waiting');

  const metrics = [
    ['pin','当前主线',focusList.length,'当前优先处理的任务，拖动卡片到主线即可置顶'],
    ['active','推进中',inProgressList.length,'正在推进的任务，不含已置顶的主线'],
    ['waiting','等待评审 / 外部',waitingList.length,'等待评审、反馈或外部条件的任务'],
    ['commit','今日 Git 提交',activity.today,'当前筛选下的今日提交数和近七日趋势'],
  ];
  $('statsBar').innerHTML=metrics.map(([symbol,label,value,tip])=>`
    <button class="stat-card metric-${symbol}" data-jump="${symbol}" data-tip="${tip} · ${symbol==='commit'?'查看今日日报':'定位到任务栏'}">
      <div class="metric-icon">${icon(symbol,20)}</div>
      <div class="metric-copy"><div class="stat-label">${label}</div><div class="stat-value">${value}</div></div>
      ${symbol==='commit'?`<div class="activity-bars" aria-label="近七日提交趋势">${activity.bars}</div>`:''}
    </button>`).join('');

  renderFocus(focusList);

  if (currentView === 'board') {
    renderBoardView(allFiltered);
  } else {
    renderListView(allFiltered);
  }

  renderStaleSection(allFiltered);
  renderTrash(allFiltered);
}

$('resetBoard').onclick=()=>{
  Object.values(filters).forEach(set=>set.clear());
  $('clearSearch').click();
};
$('statsBar').onclick=e=>{
  const metric=e.target.closest('[data-jump]')?.dataset.jump;
  if (!metric) return;
  if (metric==='commit') return $('recapBtn').click();
  const status={pin:'focus',active:'in_progress',waiting:'waiting'}[metric];
  const target=status==='focus'?$('focusSection'):$('boardContainer').querySelector('[data-lane="'+status+'"]');
  if (status==='focus' && focusFolded) target.querySelector('.fold-focus')?.click();
  const reduce=matchMedia('(prefers-reduced-motion:reduce)').matches;
  target.scrollIntoView({block:'start',behavior:reduce?'instant':'smooth'});
  if (!reduce) target.animate([{boxShadow:'0 0 0 3px var(--primary-border)'},{boxShadow:'0 0 0 3px transparent'}],{duration:1050});
};

function renderTrash(tasks) {
  const deleted = tasks.filter((t) => t.status === 'deleted');
  $('trash').classList.toggle('hidden', !deleted.length);
  $('trashCount').textContent = deleted.length;
  $('trashList').innerHTML = deleted.map((t) => `
    <div class="trash-row">
      <span>${escapeHtml(t.title)} <small class="muted-text">${escapeHtml(t.repos.join(' / '))}</small></span>
      <button type="button" class="btn btn-ghost btn-sm" data-restore-task="${escapeHtml(t.id)}">恢复到推进中</button>
    </div>
  `).join('');
}

function deleteButton(task) {
  return `<button type="button" class="quick-action delete-task" data-delete-task="${escapeHtml(task.id)}"
    aria-label="删除任务 ${escapeHtml(task.title)}" data-tip="移入回收站">${icon('trash',15)}<span>删除</span></button>`;
}

let focusFolded = false;
function createIn(status) {
  const label='新建任务并放入'+statuses[status];
  return `<button class="column-add" data-create-in="${status}" aria-label="${label}" data-tip="${label}">${icon('plus')}</button>`;
}

function renderFocus(focusList) {
  const el = $('focusSection');
  el.classList.toggle('list-focus',currentView==='list');
  if (currentView==='list') {
    el.innerHTML=`<div class="list-group-header">当前主线 <span class="count-pill">${focusList.length}</span></div>${focusList.map(listRow).join('')}`;
    return;
  }
  if (focusList.length === 0) {
    el.innerHTML = `
      <div class="focus-header">
        <h2>${icon('pin')}当前主线</h2>${createIn('focus')}
      </div>
      <div class="focus-empty">
        ${currentView === 'board' ? '把今天最重要的任务拖到这里，或点击卡片上的「设为主线」。' : '点击任务上的「设为主线」即可置顶。'}
      </div>
    `;
    return;
  }

  el.innerHTML = `
    <div class="focus-header">
      <button class="fold-focus" aria-expanded="${!focusFolded}" data-tip="展开或收起主线卡片">${icon('pin')}当前主线 <span class="count-pill">${focusList.length}</span>${icon('arrow',14)}</button>${createIn('focus')}
    </div>
    <div class="focus-grid" ${focusFolded?'hidden':''}>
      ${focusList.map((t) => renderTaskCardHtml(t, true)).join('')}
    </div>
  `;
}

function renderMergePill(kind, info, task, main) {
  const envLabel = kind==='master' ? (main || boardData.config.main || '主干') : boardData.config[kind];
  if (task && unmerged(info)) {
    const partial=info.state==='partial';
    const suffix=partial ? info.merged+'/'+info.total : info.state==='pending_mr'?'待MR':'未合';
    const cls=partial?'partial':info.state==='pending_mr'?'pending':'unmerged';
    const action=workAction(task,kind,envLabel+' '+suffix,'merge-pill is-'+cls);
    if (action) return action;
  }
  if (!info || info.state === 'unknown') return '';
  const safeLabel = escapeHtml(envLabel);
  if (info.state === 'merged') {
    return `<span class="merge-pill is-merged" title="已合入 origin/${safeLabel}">${safeLabel} ✓</span>`;
  }
  if (info.state === 'partial') {
    return `<span class="merge-pill is-partial" title="部分仓库已合入 origin/${safeLabel}（${info.merged}/${info.total}）">${safeLabel} ${info.merged}/${info.total}</span>`;
  }
  if (info.state === 'pending_mr') {
    // A local merge branch alone is not evidence of an outstanding MR.
    if (!info.unmergedCount) {
      return `<span class="merge-pill is-pending" title="仅检测到本地合并分支，请在仓库对比页核对是否还有差异">${safeLabel} 待核对</span>`;
    }
    const tip = `已建本地 ${safeLabel} 合并分支，origin/${safeLabel} 尚差 ${info.unmergedCount} 个提交`;
    return `<span class="merge-pill is-pending" title="${tip}">${safeLabel} 待MR</span>`;
  }
  const tip = info.unmergedCount
    ? `尚未合入 origin/${safeLabel}（差 ${info.unmergedCount} 个提交）`
    : `尚未合入 origin/${safeLabel}`;
  return `<span class="merge-pill is-unmerged" title="${tip}">${safeLabel} 未合</span>`;
}

function renderMergeBar(task) {
  if (task.canSubmitCode === false) return '';
  const summary=task.mergeSummary;
  if (!summary) return '';
  const pills = [
    renderMergePill('test', summary.test, task),
    renderMergePill('release', summary.release, task),
    summary.master?.state === 'merged' ? renderMergePill('master', summary.master) : '',
  ].filter(Boolean);
  if (pills.length === 0) return '';
  return `<div class="merge-bar">${pills.join('')}</div>`;
}

function repoLink(url, title, label, className, mark = '', copyBranch = '') {
  // Only allow web links, and never pass credentials from an HTTPS git remote.
  let dest;
  try {
    dest = new URL(url);
  } catch {
    return '';
  }
  if (!['https:', 'http:'].includes(dest.protocol)) return '';
  dest.username = dest.password = dest.search = dest.hash = '';
  const branchAttr = copyBranch ? ` data-copy-branch="${escapeHtml(copyBranch)}"` : '';
  const tip = copyBranch
    ? `${title} · 点击打开合并请求页并自动复制分支名`
    : `${title} · 在新的浏览器标签页打开`;
  return `<a class="${className}" href="${escapeHtml(dest.href)}" target="_blank" rel="noopener noreferrer"${branchAttr}
    data-repo-title="${escapeHtml(title)}" title="${escapeHtml(tip)}">${mark}${escapeHtml(label)} ↗</a>`;
}

function renderRepoBadges(task) {
  return task.repos.map((repo) => {
    const url = task.repoLinks?.[repo]?.mrListUrl || task.repoLinks?.[repo]?.repoUrl;
    return (url && repoLink(url, `${repo} · MR`, repo, 'badge badge-repo badge-link'))
      || `<span class="badge badge-repo">${escapeHtml(repo)}</span>`;
  }).join('');
}

function branchLabel({ branch, envRole }) {
  if (!branch || branch === 'DETACHED' || branch === 'HEAD') return '';
  if (envRole==='main') return '默认分支';
  if (envRole === 'release' || branch === 'release') return '预发分支';
  if (envRole === 'test' || /(^|[_-])test([_-]\d{4})?$/i.test(branch)) return '测试分支';
  return '开发分支';
}

function renderTaskBranches(task) {
  const byRepo = new Map();
  for (const wt of task.worktrees) {
    if (!byRepo.has(wt.repoName)) byRepo.set(wt.repoName, new Map());
    const label = branchLabel(wt);
    if (label) byRepo.get(wt.repoName).set(wt.branch, label);
  }
  const linked = task.requirement?.linkedBranch;
  if (!byRepo.size && branchLabel({ branch: linked })) {
    byRepo.set('', new Map([[linked, '文档关联分支']]));
  }
  if (!byRepo.size) {
    if (task.source === 'agent') {
      const dirName = task.agentCwd ? task.agentCwd.split(/[/\\]/).filter(Boolean).pop() : '';
      return `<div class="branch-label">${dirName ? '目录 · ' + escapeHtml(dirName) : 'Agent 对话 · 仅进度记录'}</div>`;
    }
    return '<div class="branch-label">未关联开发分支</div>';
  }

  const rows = [];
  for (const [repo, branches] of byRepo) {
    const suffix = byRepo.size > 1 ? ` · ${escapeHtml(repo)}` : '';
    if (!branches.size) {
      rows.push(`<div class="branch-label">未检出分支${suffix}</div>`);
      continue;
    }
    const hasDev = [...branches.values()].includes('开发分支');
    for (const [branch, label] of branches) {
      if (hasDev && label !== '开发分支') continue;
      const name = escapeHtml(branch);
      rows.push(`
        <button type="button" class="task-branch" data-copy-text="${name}"
          aria-label="复制${label}${suffix} ${name}" title="复制分支名 ${name}">
          ${icon('branch',15)}<span class="branch-info">
            <span class="branch-label">${label}${suffix}</span>
            <code class="branch-name">${name.replace(/[_/-]/g,'$&<wbr>')}</code>
          </span>
          <span class="branch-copy">${icon('copy',14)}<span>复制</span></span>
        </button>
      `);
    }
  }
  return `<div class="task-branches">${rows.join('')}</div>`;
}

function renderRepoTabs() {
  $('repoTabs').innerHTML = Array.from(repoTabs, ([url, title]) => `
    <span class="ws-tab">${icon('repo')}
      ${repoLink(url, title, title, 'ws-tab-label')}
      <button type="button" class="ws-tab-close" data-forget-url="${escapeHtml(url)}"
        data-tip="移除快捷入口，保留浏览器页面" aria-label="移除 ${escapeHtml(title)} 快捷入口">✕</button>
    </span>
  `).join('');
}

// Let the browser open the real link as a top-level page so Coding can use SSO.
function rememberRepoLink(link) {
  if (repoTabs.has(link.href)) return;
  repoTabs.set(link.href, link.dataset.repoTitle);
  renderRepoTabs();
  $('repoTabs').scrollTop = $('repoTabs').scrollHeight;
  $('tabbar').scrollLeft = $('tabbar').scrollWidth;
}

function renderTaskCardHtml(t, isFocus = false) {
  const repoBadges = renderRepoBadges(t);

  const dirtyBadge =
    t.totalDirty > 0
      ? `<span class="badge badge-dirty">未提交 ${t.totalDirty}</span>`
      : '';

  const unpushedBadge =
    t.totalUnpushed > 0
      ? `<span class="badge badge-unpushed">未推送 ${t.totalUnpushed}</span>`
      : '';

  const pendingBadge =
    t.requirement?.approvalStatus && /PENDING/i.test(t.requirement.approvalStatus)
      ? `<span class="badge badge-pending">待评审</span>`
      : '';

  const manualBadge = t.isManual ? `<span class="badge badge-manual">手动任务</span>` : '';
  const agentBadge = t.source === 'agent'
    ? `<span class="badge badge-agent">${escapeHtml(t.agentLabel || 'Agent')} 对话</span>`
    : (t.agentSessions?.length
      ? `<span class="badge badge-agent">${escapeHtml(t.agentSessions[0].agentLabel || 'Agent')} · ${t.agentSessions.length} 对话</span>`
      : '');
  const noRemoteBadge = t.source === 'agent' && t.canSubmitCode === false
    ? `<span class="badge badge-env" title="未关联远程仓库，已自动屏蔽代码提交能力">仅对话</span>`
    : '';
  const mergeBarHtml = renderMergeBar(t);

  const nextHtml = t.nextStep
    ? `<div class="card-hint"><strong>下一步：</strong>${escapeHtml(t.nextStep)}</div>`
    : '';

  const blockerHtml = t.blocker
    ? `<div class="card-blocker"><strong>卡点：</strong>${escapeHtml(t.blocker)}</div>`
    : '';

  const latestNote = t.notes?.[0]
    ? `<div class="card-note-preview is-note" title="${escapeHtml(t.notes[0].text)}"><span class="note-tag">手记</span>${escapeHtml(t.notes[0].text)}</div>`
    : t.recentCommits?.[0]
      ? `<div class="card-note-preview">最新提交 · ${escapeHtml(t.recentCommits[0].subject)}</div>`
      : '';


  const nextStatus = isFocus ? 'in_progress' : 'focus';

  return `
    <article draggable="${currentView === 'board'}" data-status="${t.status}" class="task-card ${isFocus ? 'is-focus' : ''}" data-task-id="${escapeHtml(t.id)}">
      <div class="card-top">
        <div class="card-title-wrap">
          ${currentView === 'board' ? '<span class="card-grip" aria-hidden="true" data-tip="拖到目标栏即可更改状态，点击卡片查看详情"></span>' : ''}
          <div role="button" tabindex="0" class="card-title open-task">${escapeHtml(t.title)}</div>
          <button class="rename-btn" title="自定义需求名" data-rename-task="${escapeHtml(t.id)}">✎</button>
        </div>
        <div class="card-time">${formatRelativeTime(t.lastActivityIso)}</div>
      </div>
      <div class="tag-row">
        ${t.groupLabel ? '<span class="badge badge-pending">'+escapeHtml(t.groupLabel)+'</span>' : ''}${manualBadge}${agentBadge}${noRemoteBadge}${repoBadges}${pendingBadge}${dirtyBadge}${unpushedBadge}
        ${mergeBarHtml}
      </div>
      ${renderTaskBranches(t)}
      ${nextHtml}
      ${blockerHtml}
      ${latestNote}
      ${quickNote(t)}
      <div class="card-actions">
        <div class="card-tools">
          ${workAction(t,'folder','打开目录','quick-action open-folder')}
          ${workAction(t,'mr','提MR','quick-action start-mr')}
          <button class="quick-action" data-quick-note>${icon('note',14)}速记</button>
        </div>
        <div class="card-status-actions">
          <button class="quick-action focus-btn" data-quick-status="${nextStatus}" data-task-id="${escapeHtml(t.id)}"
            data-tip="${isFocus?'移出主线':'设为主线'}" aria-label="${isFocus?'移出主线':'设为主线'}">${icon('pin')}</button>
          ${t.status !== 'done'
            ? `<button class="quick-action" data-quick-status="done" data-task-id="${escapeHtml(t.id)}" data-tip="标记收尾" aria-label="标记收尾">${icon('done')}</button>`
            : `<button class="quick-action" data-quick-status="archived" data-task-id="${escapeHtml(t.id)}">归档</button>`}
          ${deleteButton(t)}
        </div>
      </div>
    </article>
  `;
}

function renderBoardView(tasks) {
  const html = `
    <div class="board-columns">
      ${COLUMNS.map((col) => {
        const list = tasks.filter((t) => t.status === col.key);
        return `
          <div class="column" data-lane="${col.key}" data-drop-status="${col.key}">
            <div class="column-header">
              <div class="column-title">
                ${icon(col.key==='in_progress'?'active':col.key,17)}<span>${col.label}</span>
                <span class="count-pill">${list.length}</span>
              </div>
              ${col.key==='done'?'':createIn(col.key)}
            </div>
            <div class="card-list">
              ${
                list.length
                  ? list.map((t) => renderTaskCardHtml(t)).join('')
                  : `<div class="empty-lane">${icon('board',22)}暂无任务<span>拖动卡片到这里</span></div>`
              }
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
  $('boardContainer').innerHTML = html;
}

function listRow(t) {
  const id=escapeHtml(t.id);
  const focus=t.status==='focus';
  return `<div class="list-row" data-task-id="${id}">
    <div class="list-task"><button class="card-title open-task">${escapeHtml(t.title)}</button>${renderTaskBranches(t)}</div>
    <div class="tag-row">
      ${t.groupLabel?'<span class="badge badge-pending">'+escapeHtml(t.groupLabel)+'</span>':''}
      ${t.source==='agent'?`<span class="badge badge-agent">${escapeHtml(t.agentLabel||'Agent')} 对话</span>`:''}
      ${renderRepoBadges(t)}
      ${t.totalDirty?`<span class="badge badge-dirty">未提交 ${t.totalDirty}</span>`:''}
    </div>
    <div class="muted-text">${escapeHtml(t.blocker || t.nextStep || t.notes?.[0]?.text || '—')}</div>
    <div class="row-end">
      <span class="card-time">${formatRelativeTime(t.lastActivityIso)}</span>
      <div class="row-actions">
        <button class="quick-action" data-quick-status="${focus?'in_progress':'focus'}" data-task-id="${id}">${focus?'移出主线':'设为主线'}</button>
        ${t.status==='done'?'':`<button class="quick-action" data-quick-status="done" data-task-id="${id}">✓ 标记收尾</button>`}
        <button class="quick-action" data-rename-task="${id}">✎ 重命名</button>
        ${deleteButton(t)}
      </div>
    </div>
  </div>`;
}

function renderListView(tasks) {
  $('boardContainer').innerHTML=`<div class="list-view">${COLUMNS.map(col=>{
    const list=tasks.filter(t=>t.status===col.key);
    return `<div class="list-group" data-lane="${col.key}">
      <div class="list-group-header">${col.label}<span class="count-pill">${list.length}</span></div>
      ${list.map(listRow).join('') || '<div class="muted-text" style="padding:12px 16px">暂无任务</div>'}
    </div>`;
  }).join('')}</div>`;
}

function renderStaleSection(tasks) {
  const section = $('staleSection');
  const staleList = tasks.filter((t) => t.status === 'stale' || t.status === 'archived');
  if (!showStale || staleList.length === 0) {
    section.replaceChildren();
    section.classList.add('hidden');
    return;
  }
  section.classList.remove('hidden');
  section.innerHTML = `
    <div class="focus-header">
      <h2 style="color:var(--text-secondary)">已搁置 / 已归档（${staleList.length}）</h2>
      <span class="muted-text">点击卡片可重新激活，或清理本地旧 worktree</span>
    </div>
    <div class="${currentView==='list'?'list-group':'stale-grid'}">
      ${staleList.map(t=>currentView==='list'?listRow(t):renderTaskCardHtml(t)).join('')}
    </div>
  `;
}

function openDrawer(taskId) {
  const task = boardData?.tasks.find((t) => t.id === taskId);
  if (!task) return;
  selectedTaskId = taskId;
  renderDrawer(task);
  $('drawerBackdrop').classList.remove('hidden');
  $('detailDrawer').classList.remove('hidden');
}

function closeDrawer() {
  selectedTaskId = null;
  $('drawerBackdrop').classList.add('hidden');
  $('detailDrawer').classList.add('hidden');
}

function renderDrawer(task) {
  $('drawerSourceBadge').textContent = task.isManual
    ? '手动创建任务'
    : task.source === 'agent'
      ? `${task.agentLabel || 'Agent'} 对话任务`
      : task.requirement
        ? '需求文档 + Git'
        : 'Git Worktree 自动识别';

  $('drawerTitleInput').value = task.title;
  $('drawerGroup').value = task.groupLabel || '';
  $('groupChoices').innerHTML = [...new Set(boardData.tasks.filter(t=>t.status!=='deleted').map(t=>t.groupLabel).filter(Boolean))]
    .map(name=>`<option value="${escapeHtml(name)}"></option>`).join('');
  $('drawerNextStep').value = task.nextStep || '';
  $('drawerBlocker').value = task.blocker || '';

  $('drawerStatusRow').innerHTML = STATUS_OPTIONS.map(
    (s) => `
      <button class="status-pill ${task.status === s.key ? 'active' : ''}" data-set-status="${s.key}">
        ${s.label}
      </button>
    `
  ).join('');

  // Requirement section
  const reqSec = $('drawerReqSection');
  if (task.requirement) {
    const r = task.requirement;
    reqSec.classList.remove('hidden');
    reqSec.innerHTML = `
      <h3>关联需求文档</h3>
      <div class="wt-item">
        <div class="wt-top">
          <strong>${escapeHtml(r.title)}</strong>
          <button class="btn btn-ghost btn-sm" data-open-path="${escapeHtml(r.path)}">打开目录/文件</button>
        </div>
        ${r.approvalStatus ? `<div class="muted-text" style="margin-bottom:4px">评审状态：${escapeHtml(r.approvalStatus)}</div>` : ''}
        <div class="wt-path">${escapeHtml(r.path)}</div>
      </div>
    `;
  } else {
    reqSec.classList.add('hidden');
    reqSec.innerHTML = '';
  }

  // Agent sessions section
  const agentSec = $('drawerAgentSection');
  if (agentSec) {
    if (task.agentSessions?.length) {
      agentSec.classList.remove('hidden');
      agentSec.innerHTML = `
        <h3>关联 Agent 对话（${task.agentSessions.length}）</h3>
        ${task.canSubmitCode === false ? '<div class="muted-text" style="margin-bottom:8px">当前对话未关联远程仓库，已自动屏蔽提 MR 与远程合并能力。</div>' : ''}
        ${task.agentSessions
          .map(
            (s) => `
          <div class="wt-item">
            <div class="wt-top">
              <div class="tag-row">
                <span class="badge badge-agent">${escapeHtml(s.agentLabel || s.agent || 'Agent')}</span>
                ${s.branch ? `<span class="badge badge-env">${escapeHtml(s.branch)}</span>` : ''}
                <span class="muted-text">${formatRelativeTime(s.lastActivityIso)}</span>
              </div>
              <div class="wt-actions">
                ${s.cwd ? `<button class="btn btn-ghost btn-sm" data-open-path="${escapeHtml(s.cwd)}">打开目录</button>` : ''}
              </div>
            </div>
            <div class="wt-branch">${escapeHtml(s.title)}</div>
            ${s.cwd ? `<div class="wt-path" style="margin-top:4px">${escapeHtml(s.cwd)}</div>` : ''}
          </div>
        `
          )
          .join('')}
      `;
    } else {
      agentSec.classList.add('hidden');
      agentSec.innerHTML = '';
    }
  }

  // Worktrees section
  const wtSec = $('drawerWtSection');
  if (task.worktrees.length > 0) {
    wtSec.classList.remove('hidden');
    wtSec.innerHTML = `
      <h3>关联仓库与 Worktree（${task.worktrees.length}）</h3>
      ${task.worktrees
        .map(
          (w) => `
        <div class="wt-item">
          <div class="wt-top">
            <div class="tag-row">
              <span class="badge badge-repo">${escapeHtml(w.repoName)}</span>
              <span class="badge badge-env">${escapeHtml(w.envRole)}</span>
              ${w.dirtyCount ? `<span class="badge badge-dirty">未提交 ${w.dirtyCount}</span>` : ''}
              ${w.unpushed ? `<span class="badge badge-unpushed">未推送 ${w.unpushed}</span>` : ''}
            </div>
            <div class="wt-actions">
              ${w.canSubmitCode !== false && (w.links?.mrCreateUrl || w.links?.mrListUrl || w.links?.repoUrl) && branchLabel(w) ? repoLink(w.links.mrCreateUrl || w.links.mrListUrl || w.links.repoUrl, `${w.repoName} · 新建合并请求`, '提MR', 'btn btn-primary btn-sm link-btn', '', w.branch) : ''}
              ${w.canSubmitCode !== false && w.links?.mrListUrl ? repoLink(w.links.mrListUrl, `${w.repoName} · MR`, '合并请求', 'btn btn-ghost btn-sm link-btn') : ''}
              ${branchLabel(w) ? `<button class="btn btn-ghost btn-sm" data-copy-text="${escapeHtml(w.branch)}">复制分支</button>` : ''}
              <button class="btn btn-ghost btn-sm" data-open-path="${escapeHtml(w.path)}">打开目录</button>
            </div>
          </div>
          <div class="wt-branch">${branchLabel(w) ? escapeHtml(w.branch) : '未检出分支'}</div>
          ${
            w.canSubmitCode !== false && w.mergeStatus
              ? `<div class="merge-bar" style="margin-top:6px">
                  ${renderMergePill('test', w.mergeStatus.test)}
                  ${renderMergePill('release', w.mergeStatus.release)}
                  ${renderMergePill('master', w.mergeStatus.master,null,w.main)}
                </div>`
              : ''
          }
          <div class="wt-path" style="margin-top:4px">${escapeHtml(w.path)}</div>
        </div>
      `
        )
        .join('')}
    `;
  } else {
    wtSec.classList.add('hidden');
    wtSec.innerHTML = '';
  }

  // Combined Timeline (Notes + Git Commits)
  const items = [
    ...(task.notes || []).map((n) => ({
      type: 'note',
      date: n.createdAt,
      text: n.text,
      meta: '手记进度',
    })),
    ...(task.recentCommits || []).map((c) => ({
      type: 'commit',
      date: c.date,
      text: c.subject,
      meta: `${c.repo} · ${c.shortHash}`,
    })),
  ].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));

  $('drawerTimeline').innerHTML = items.length
    ? items
        .map(
          (it) => `
      <div class="timeline-item ${it.type === 'note' ? 'is-note' : ''}">
        <div class="timeline-meta">
          <span>${it.type === 'note' ? '手记 · ' : '提交 · '}${escapeHtml(it.meta)}</span>
          <span>${formatRelativeTime(it.date)}</span>
        </div>
        <div class="timeline-text">${escapeHtml(it.text)}</div>
      </div>
    `
        )
        .join('')
    : `<div class="muted-text">还没有进度记录，在上方输入一条开始记录吧。</div>`;

  $('drawerMetaFooter').textContent = `最近活跃：${formatRelativeTime(task.lastActivityIso)}`;
  $('archiveTaskBtn').classList.toggle('hidden', task.status === 'archived');
  $('deleteTaskBtn').dataset.deleteTask = task.id;
}

async function patchTask(taskId, patch, toastMsg) {
  try {
    const res = await api(`/api/tasks/${encodeURIComponent(taskId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    if (patch.status==='focus') focusFolded=false;
    boardData = res.board;
    renderAll();
    if (selectedTaskId === taskId) {
      const updated = boardData.tasks.find((t) => t.id === taskId);
      if (!updated || updated.status === 'deleted' || patch.status === 'archived') closeDrawer();
      else renderDrawer(updated);
    }
    if (toastMsg) showToast(toastMsg);
    return true;
  } catch (err) {
    if ($('taskDialog').open) $('actionError').textContent = '保存失败，请重试。' + err.message;
    else showToast('保存失败 · ' + err.message);
    return false;
  }
}

const reports = initReports({ $, api, esc:escapeHtml, toast:showToast, renderAll });

function showTaskDialog(task, action) {
  const dialog = $('taskDialog');
  const deleting = action === 'delete';
  dialog.dataset.action = action;
  dialog.dataset.actionTask = task.id;
  $('actionTitle').textContent = deleting ? '将任务移入回收站？' : '重命名任务';
  $('actionNote').textContent = deleting
    ? '可从看板底部的回收站恢复。手记、代码和本地分支都会保留。'
    : task.isManual ? '修改后将在看板和进展记录中同步更新。' : '留空可恢复自动识别的任务名称。';
  $('actionTarget').textContent = task.title;
  $('actionTarget').hidden = !deleting;
  $('renameField').hidden = deleting;
  $('renameInput').disabled = deleting;
  $('renameInput').required = task.isManual;
  $('renameInput').value = task.title;
  $('actionSubmit').textContent = deleting ? '移入回收站' : '保存名称';
  $('actionError').textContent = '';
  dialog.showModal();
  if (deleting) $('actionCancel').focus();
  else $('renameInput').select();
}

$('actionForm').onsubmit = async (e) => {
  e.preventDefault();
  const dialog = $('taskDialog');
  const deleting = dialog.dataset.action === 'delete';
  const title = $('renameInput').value.trim();
  if (!deleting && $('renameInput').required && !title) {
    $('actionError').textContent = '请输入任务名称';
    return;
  }
  $('actionSubmit').disabled = true;
  const ok = await patchTask(dialog.dataset.actionTask, deleting ? {status:'deleted'} : {title},
    deleting ? '已移入回收站' : '任务名称已更新');
  $('actionSubmit').disabled = false;
  if (ok && dialog.open) dialog.close();
};

for (const dialog of document.querySelectorAll('dialog')) {
  const busy = () => dialog.querySelector('button[type="submit"]')?.disabled;
  dialog.addEventListener('cancel', (e) => { if (busy()) e.preventDefault(); });
  dialog.addEventListener('click', (e) => {
    if (busy()) return;
    if (e.target === dialog || e.target.closest('[data-dismiss]')) dialog.close();
  });
}

document.addEventListener('click', async (e) => {
  const setupNav = e.target.closest('a[href="/setup.html"], [data-cancel-scan]');
  if (setupNav) {
    e.preventDefault();
    boardAbort?.abort();
    boardAbort = null;
    location.href = '/setup.html';
    return;
  }
  const create=e.target.closest('[data-create-in]');
  if (create) {
    $('newTaskBtn').click();
    $('newStatus').value=create.dataset.createIn;
    return;
  }
  if (e.target.closest('.fold-focus')) {
    focusFolded=!focusFolded;
    document.querySelector('.fold-focus').setAttribute('aria-expanded',String(!focusFolded));
    document.querySelector('.focus-grid').hidden=focusFolded;
    return;
  }
  const work=e.target.closest('[data-work]');
  if (work) return showWorkOptions(work);
  if (e.target.closest('#workOptions a,#workOptions button')) $('workDialog').close();
  const copyMerge=e.target.closest('[data-copy-merge]');
  if (copyMerge) {
    try { await navigator.clipboard.writeText(copyMerge.dataset.copyMerge); showToast('已复制合并信息'); }
    catch { showToast('复制失败，请允许访问剪贴板'); }
    return;
  }
  if (e.target.closest('[data-quick-note]')) {
    const form=e.target.closest('.task-card').querySelector('.quick-note');
    form.hidden=false;
    drafts.set(form.dataset.note,form.querySelector('input').value);
    form.querySelector('input').focus();
    return;
  }
  const form=e.target.closest('.quick-note');
  if (form) {
    if (e.target.closest('[data-cancel-note]')) cancelNote(form);
    return;
  }
  const forget = e.target.closest('[data-forget-url]');
  if (forget) {
    repoTabs.delete(forget.dataset.forgetUrl);
    renderRepoTabs();
    return;
  }

  const link = e.target.closest('a[data-repo-title]');
  if (link) {
    rememberRepoLink(link);
    const branch = link.dataset.copyBranch;
    if (branch) {
      try {
        await navigator.clipboard.writeText(branch);
        showToast(`已复制分支 ${branch}，正在打开合并请求页`);
      } catch {
        showToast(`正在打开合并请求页，请手动复制分支：${branch}`);
      }
    }
    return;
  }

  if (e.target.closest('[data-external-link]')) {
    e.stopPropagation();
    return;
  }

  const remove = e.target.closest('[data-delete-task]');
  if (remove) {
    const task = boardData?.tasks.find((t) => t.id === remove.dataset.deleteTask);
    if (task) showTaskDialog(task, 'delete');
    return;
  }

  const restore = e.target.closest('[data-restore-task]');
  if (restore) {
    await patchTask(restore.dataset.restoreTask, { status: 'in_progress' }, '已恢复到推进中');
    return;
  }

  const renameBtn = e.target.closest('[data-rename-task]');
  if (renameBtn) {
    e.stopPropagation();
    const taskId = renameBtn.dataset.renameTask;
    const task = boardData?.tasks.find((t) => t.id === taskId);
    if (!task) return;
    showTaskDialog(task, 'rename');
    return;
  }

  const quickBtn = e.target.closest('[data-quick-status]');
  if (quickBtn) {
    e.stopPropagation();
    const taskId = quickBtn.dataset.taskId;
    const status = quickBtn.dataset.quickStatus;
    const label = STATUS_OPTIONS.find((s) => s.key === status)?.label || status;
    await patchTask(taskId, { status }, `已移动到「${label}」`);
    return;
  }

  const setStatusBtn = e.target.closest('[data-set-status]');
  if (setStatusBtn && selectedTaskId) {
    await patchTask(selectedTaskId, { status: setStatusBtn.dataset.setStatus }, '状态已更新');
    return;
  }

  const copyBtn = e.target.closest('[data-copy-text]');
  if (copyBtn) {
    try {
      await navigator.clipboard.writeText(copyBtn.dataset.copyText);
      showToast('已复制分支名');
    } catch {
      const name = copyBtn.querySelector('.branch-name') || copyBtn.closest('.wt-item')?.querySelector('.wt-branch');
      if (name) window.getSelection()?.selectAllChildren(name);
      showToast('无法访问剪贴板，请按 ⌘C 或 Ctrl+C 复制分支名');
    }
    return;
  }

  const openPathBtn = e.target.closest('[data-open-path]');
  if (openPathBtn) {
    try {
      await api('/api/open-path', {
        method: 'POST',
        body: JSON.stringify({ path: openPathBtn.dataset.openPath }),
      });
      showToast('已请求系统打开目录');
    } catch (err) {
      showToast(err.message);
    }
    return;
  }

  const card = e.target.closest('[data-task-id]');
  if (card) {
    openDrawer(card.dataset.taskId);
  }
});

$('searchInput').addEventListener('input', (e) => {
  searchQuery = e.target.value;
  $('clearSearch').hidden=!searchQuery;
  renderAll();
});

$('showStaleToggle').addEventListener('change', (e) => {
  showStale = e.target.checked;
  renderAll();
});

$('viewSwitch').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-view]');
  if (!btn) return;
  currentView = btn.dataset.view;
  document.querySelector('.heading-title h2').textContent=currentView==='list'?'任务清单':'任务看板';
  for (const b of $('viewSwitch').querySelectorAll('.seg-btn')) {
    b.classList.toggle('active', b === btn);
    b.setAttribute('aria-pressed',String(b===btn));
  }
  renderAll();
});

$('refreshBtn').addEventListener('click', () => loadBoard(true, false));
$('syncRemoteBtn').addEventListener('click', () => loadBoard(true, true));
$('closeDrawerBtn').addEventListener('click', closeDrawer);
$('drawerBackdrop').addEventListener('click', closeDrawer);

// Save drawer fields on blur / Enter
function bindFieldSave(el, field) {
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      el.blur();
    }
  });
  el.addEventListener('blur', () => {
    if (!selectedTaskId) return;
    const task = boardData?.tasks.find((t) => t.id === selectedTaskId);
    if (!task) return;
    if (task && (task[field] || '') !== el.value) {
      patchTask(selectedTaskId, { [field]: el.value }, '已保存');
    }
  });
}

bindFieldSave($('drawerGroup'), 'groupLabel');
bindFieldSave($('drawerTitleInput'), 'title');
bindFieldSave($('drawerNextStep'), 'nextStep');
bindFieldSave($('drawerBlocker'), 'blocker');

$('noteForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!selectedTaskId) return;
  const text = $('noteInput').value.trim();
  if (!text) return;
  try {
    const res = await api('/api/notes', {
      method: 'POST',
      body: JSON.stringify({ taskId: selectedTaskId, text }),
    });
    boardData = res.board;
    $('noteInput').value = '';
    renderAll();
    const updated = boardData.tasks.find((t) => t.id === selectedTaskId);
    if (updated) renderDrawer(updated);
    showToast('已记录一条进度');
  } catch (err) {
    showToast(err.message);
  }
});

$('archiveTaskBtn').addEventListener('click', () => {
  if (selectedTaskId) patchTask(selectedTaskId, { status: 'archived' }, '已归档');
});

$('newTaskBtn').addEventListener('click', () => {
  $('newTaskForm').reset();
  $('createError').textContent = '';
  $('newTaskModal').showModal();
  $('newTitle').focus();
});

$('newTaskForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!$('newTitle').value.trim()) {
    $('createError').textContent = '请输入任务标题';
    $('newTitle').focus();
    return;
  }
  const submit = e.currentTarget.querySelector('button[type="submit"]');
  submit.disabled = true;
  try {
    const res = await api('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({
        title: $('newTitle').value,
        status: $('newStatus').value,
        category: $('newCategory').value,
        nextStep: $('newNextStep').value,
      }),
    });
    if ($('newStatus').value==='focus') focusFolded=false;
    boardData = res.board;
    $('newTaskModal').close();
    if (reports.active) reports.today();
    else renderAll();
    showToast('已创建任务');
  } catch (err) {
    $('createError').textContent = err.message;
  } finally {
    submit.disabled = false;
  }
});

$('clearSearch').onclick=()=>{
  $('searchInput').value='';
  $('searchInput').dispatchEvent(new Event('input'));
  $('searchInput').focus();
};

document.addEventListener('keydown', e=>{
  if (e.isComposing || document.querySelector('dialog[open]')) return;
  if (e.target.matches('.task-card .open-task') && ['Enter',' '].includes(e.key)) {
    e.preventDefault();
    e.target.click();
    return;
  }
  if (e.key==='Escape') {
    e.preventDefault();
    const note=e.target.closest('.quick-note');
    if (note) cancelNote(note);
    else if (selectedTaskId) closeDrawer();
    else document.activeElement?.blur();
    return;
  }
  if (e.altKey || e.target.isContentEditable || e.target.closest('input,textarea,select')) return;
  const mod=e.ctrlKey || e.metaKey;
  if ((!mod && e.key==='/') || (mod && e.key.toLowerCase()==='k')) {
    e.preventDefault();
    if (selectedTaskId) closeDrawer();
    $('searchInput').select();
    $('searchInput').focus();
  } else if (!mod && e.key.toLowerCase()==='n' && !e.repeat) {
    e.preventDefault();
    if (selectedTaskId) closeDrawer();
    $('newTaskBtn').click();
  }
});

// Place hints outside the sticky, horizontally scrolling tab bar.
function initHints() {
  const tip = $('topTip');
  let owner;
  function hide() {
    owner?.removeAttribute('aria-describedby');
    owner = null;
    tip.hidden = true;
  }
  function show(e) {
    const target = e.target.closest('[data-tip]');
    if (owner === target) return;
    hide();
    if (!target || !$('dropBar').hidden) return;
    owner = target;
    target.setAttribute('aria-describedby',tip.id);
    tip.textContent = target.dataset.tip;
    tip.hidden = false;
    const rect = target.getBoundingClientRect();
    const x = rect.left + rect.width/2;
    const left = Math.max(8,Math.min(x-tip.offsetWidth/2,innerWidth-tip.offsetWidth-8));
    tip.style.left = left+'px';
    tip.style.setProperty('--arrow',x-left+'px');
    const above = rect.bottom+tip.offsetHeight+12 > innerHeight;
    tip.classList.toggle('above',above);
    tip.style.top = (above ? rect.top-tip.offsetHeight-9 : rect.bottom+9)+'px';
  }
  document.addEventListener('mouseover',show);
  document.addEventListener('focusin',show);
  document.addEventListener('mouseout',e=>{
    if (owner && !owner.contains(e.relatedTarget)) hide();
  });
  for (const type of ['focusout','pointerdown','dragstart','scroll','resize','keydown']) {
    window.addEventListener(type,hide,true);
  }
}

function initCardMoves() {
  const bar = $('dropBar');
  const targets = STATUS_OPTIONS.filter(s=>s.key==='focus' || COLUMNS.some(c=>c.key===s.key));
  bar.innerHTML = targets.map(s=>`<div data-drop-status="${s.key}">${s.label}</div>`).join('');
  let source, over, saving = false;
  const interactive = 'a,button,input,textarea,select';
  function highlight(zone) {
    if (over === zone) return;
    over?.classList.remove('drop-ready');
    over = zone;
    over?.classList.add('drop-ready');
  }
  function reset() {
    highlight(null);
    source?.classList.remove('moving');
    source = null;
    bar.hidden = true;
    document.body.classList.remove('dragging-task');
  }
  document.addEventListener('pointerdown', e=>{
    const card = e.target.closest('.task-card');
    if (card) card.draggable = currentView === 'board' && !e.target.closest(interactive);
  },true);
  document.addEventListener('dragstart', e=>{
    const card = e.target.closest('.task-card');
    if (!card) return;
    if (saving || !card.draggable || e.target !== card) return e.preventDefault();
    source = card;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-workpulse-task',card.dataset.taskId);
    const preview = document.createElement('div');
    preview.className = 'move-preview';
    preview.textContent = card.querySelector('.card-title').textContent;
    document.body.append(preview);
    e.dataTransfer.setDragImage(preview,16,20);
    requestAnimationFrame(()=>{
      preview.remove();
      if (source !== card) return;
      card.classList.add('moving');
      document.body.classList.add('dragging-task');
      for (const slot of bar.children) slot.classList.toggle('origin',slot.dataset.dropStatus===card.dataset.status);
      bar.hidden = false;
    });
  });
  function destination(e) {
    const zone = e.target.closest('[data-drop-status]');
    if (zone && zone.dataset.dropStatus !== source.dataset.status) return zone;
  }
  document.addEventListener('dragover', e=>{
    if (!source) return;
    e.preventDefault();
    const zone = destination(e);
    highlight(zone);
    e.dataTransfer.dropEffect = zone ? 'move' : 'none';
  });
  document.addEventListener('dragleave', e=>{
    if (over && !over.contains(e.relatedTarget)) highlight(null);
  });
  document.addEventListener('dragend',reset);
  document.addEventListener('drop', async e=>{
    if (!source) return;
    e.preventDefault();
    const card = source;
    const status = destination(e)?.dataset.dropStatus;
    reset();
    if (!status || !card.isConnected) return;
    if (status==='focus') focusFolded=false;
    saving = true;
    card.inert = true;
    card.classList.add('saving-move');
    try {
      const label = targets.find(s=>s.key===status).label;
      await patchTask(card.dataset.taskId,{status},'已移动到「'+label+'」');
    } finally {
      saving = false;
      card.inert = false;
      card.classList.remove('saving-move');
    }
  });
}
initHints();
initCardMoves();

loadBoard(false);
