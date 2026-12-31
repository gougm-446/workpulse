import { calendarHtml } from './calendar.js?v=2';
import { bounds, dateKey, periods, summarize, present, outstanding, statuses, reportInput } from './progress.js?v=3';

function evidence(group, esc) {
  const tasks = group.tasks.map(t => `
    <button class="source-link" data-task-id="${esc(t.id)}">${esc(t.title)} ↗</button>`).join('');
  const records = group.events.map(e => `
    <div class="event-row">
      <time>${e.day.slice(5)} ${e.at.toTimeString().slice(0,5)}</time>
      <span data-kind="${e.type}">${e.type}</span>
      <div>${e.repo ? esc(e.repo)+' · ' : ''}${esc(e.text)} ${e.hash ? '<code>'+esc(e.hash)+'</code>' : ''}</div>
    </div>`).join('');
  return `<details class="report-sources">
    <summary>查看依据 · ${group.events.length} 条</summary>
    <div class="source-links">${tasks}</div>${records}
  </details>`;
}

function requirementHtml(item, i, esc) {
  const label = item.group.open ? 'open' : item.status === '已收尾' ? 'done' : 'other';
  return `<article class="progress-item">
    <div class="report-heading">
      <span class="req-number">${String(i + 1).padStart(2,'0')}</span>
      <button class="progress-title" data-task-id="${esc(item.group.tasks[0].id)}" title="查看任务详情">${esc(item.title)}</button>
      <span class="report-state state-${label}">${esc(item.status)}</span>
    </div>
    <dl>
      <dt>本期工作</dt><dd>${esc(item.work)}</dd>
      <dt>当前进展</dt><dd>${esc(item.stage || '看板标记为「'+item.status+'」')}</dd>
      <dt>待处理</dt><dd class="${item.todo === '暂无记录' ? 'no-todo' : 'has-todo'}">${esc(item.todo)}</dd>
    </dl>
    ${evidence(item.group,esc)}
  </article>`;
}

function structuredReportHtml(structured, esc) {
  if (!structured) return '';
  const renderList = (arr, emptyText = '无') =>
    arr?.length
      ? `<ul>${arr.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>`
      : `<p class="structured-empty">${esc(emptyText)}</p>`;
  return `<section class="structured-report">
    <div class="structured-block">
      <h3>${esc(structured.progressTitle)}</h3>
      ${renderList(structured.progressLines)}
    </div>
    <div class="structured-block is-risk">
      <h3>风险点</h3>
      ${renderList(structured.risks, '无')}
    </div>
    <div class="structured-block">
      <h3>${esc(structured.planTitle)}</h3>
      ${renderList(structured.nextPlans)}
    </div>
  </section>`;
}

function reportHtml(report, summary, esc) {
  const open = report.groups.filter(g=>g.open).length;
  const done = report.groups.filter(g=>g.status === '已收尾').length;
  const inactive = report.groups.length - open - done;
  const counters = [report.groups.length+' 项需求',open && open+' 项进行中',done && done+' 项已收尾',
    inactive && inactive+' 项搁置或归档'].filter(Boolean);
  const details = summary.items.map((item,i)=>requirementHtml(item,i,esc)).join('');
  const edits = report.edits.map(g=>`<button data-task-id="${esc(g.tasks[0].id)}" class="source-link">${esc(g.title)} · ${esc(g.status)} ↗</button>`).join('');
  const adjustments = report.adjustments.map(g=>`<button data-task-id="${esc(g.tasks[0].id)}" class="source-link">${esc(g.title)} · ${esc(g.events.filter(e=>e.statusOnly).reverse().map(e=>e.day.slice(5)+' '+e.text).join(' → '))} ↗</button>`).join('');
  const empty = report.taskCount ? '本期只有状态或时间更新，未记录具体工作。' : '这段时间内没有匹配的进展，请切换日期或检查搜索条件。';
  return `<section class="period-overview">
    <div class="report-summary-line">
      <strong>${summary.overview ? 'AI 摘要' : '本期概览'}</strong>
      ${counters.map(s=>`<span>${s}</span>`).join('')}
    </div>
    ${summary.overview ? `<p>${esc(summary.overview)}</p>` : ''}
  </section>
  ${structuredReportHtml(summary.structured, esc)}
  ${details || '<div class="no-progress">'+empty+'</div>'}
  ${adjustments ? `<details class="edit-list"><summary>状态调整 · ${report.adjustments.length} 项</summary>${adjustments}</details>` : ''}
  ${edits ? `<details class="edit-list"><summary>仅记录了更新时间 · ${report.edits.length} 项</summary>${edits}</details>` : ''}
  <p class="report-tip">本期依据包括 ${report.totals['手记']} 条手记、${report.totals['任务更新']} 次任务更新、${report.totals['提交']} 次本地提交。进展和待办参考最新看板，已排除回收站。</p>`;
}

function attentionHtml(report,esc) {
  if (!report.attention.length) return '';
  return `<section class="attention-panel">
    <h3>其他待关注 <span>${report.attention.length}</span></h3>
    <p>不计入本期成果</p>
    ${report.attention.map(t=>`
      <button data-task-id="${esc(t.id)}">
        <strong>${esc(t.title)}</strong>
        <span>${esc(statuses[t.status])} · ${esc(outstanding(t))}</span>
      </button>`).join('')}
  </section>`;
}

export function initReports({ $, api, esc, toast, renderAll }) {
  let unit = '';
  let anchor = dateKey(new Date());
  let month = anchor.slice(0,7);
  let view = null;
  const inProgress = new Map();

  function showCalendar() {
    if (!view) return;
    const {counts,start,end} = view.report;
    $('calendar').innerHTML = calendarHtml({month, anchor, unit, today:dateKey(new Date()), counts, start, end});
  }

  function showContent(current) {
    if (current !== view) return;
    const {report,ai,busy,error} = current;
    const summary = present(report,ai);
    current.markdown = summary.markdown;
    $('progressContent').innerHTML = reportHtml(report,summary,esc);
    $('copyReport').disabled = busy === 'lookup' || (!report.taskCount && !report.attention.length);
    $('copyReport').textContent = (busy && !ai ? '复制本地' : '复制')+periods[unit][2];
    $('generateAI').hidden=!current.enabled;
    $('generateAI').disabled = !!busy || !report.groups.length;
    $('generateAI').classList.toggle('loading',busy === 'generate');
    $('generateLabel').textContent = busy === 'generate' ? '归纳中…' : ai ? '重新生成' : 'AI 总结';
    $('reportStatus').classList.toggle('report-error',!!error);
    const agentNames = { joycode: 'JoyCode', codex: 'Codex', antigravity: 'Antigravity', claude: 'Claude Code', cursor: 'Cursor Agent' };
    const agentName = ai?.agentLabel || agentNames[current.agent] || 'JoyCode';
    $('reportStatus').textContent = error || (!current.enabled ? '本地整理' : busy === 'generate' ? `正在通过 ${agentName} 按需求整理进展，可以先查看其他日期。` :
      busy === 'lookup' ? '正在读取本机报告…' :
      ai ? agentName + (current.cached ? ' · 本机缓存 · ' : ' 已生成 · ') + new Date(ai.generatedAt).toLocaleString('zh-CN', { hour12: false }) :
      report.groups.length ? `当前为本地整理。点击 AI 总结，将通过 ${agentName} 在线归纳所选需求的进展、手记和待办。` : '');
    if (!current.enabled || error) {
      const link = document.createElement('a');
      link.href = '/setup.html#ai';
      link.textContent = current.enabled ? '检查 AI 连接' : '接入 AI 总结';
      $('reportStatus').append(' · ',link);
    }
  }

  async function requestSummary(current, mode) {
    const {key, query} = current;
    current.busy = mode === 'lookup' && !inProgress.has(key) ? 'lookup' : 'generate';
    current.error = '';
    showContent(current);
    // A matching request from another window can still be running.
    const slowLookup = current.busy === 'lookup' && setTimeout(()=>{
      if (view !== current) return;
      $('copyReport').disabled = false;
      $('reportStatus').textContent = '正在等待报告，可以先复制本地整理的内容。';
    },500);
    try {
      let job = inProgress.get(key);
      if (!job) {
        const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key));
        const revision = Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
        if (mode === 'lookup' && current !== view) return;
        job = api('/api/report-summary',{method:'POST',body:JSON.stringify({...query,mode,revision})});
        if (mode !== 'lookup') inProgress.set(key,job);
      }
      const {result,sources,cached} = await job;
      if (result) {
        const ids = current.report.groups.map(g=>g.tasks.map(t=>t.id));
        if (JSON.stringify(ids) !== JSON.stringify(sources)) throw Error('任务已变化，请刷新看板后重试');
        current.ai = result;
        current.cached = !!cached;
      }
    } catch (error) {
      current.error = (mode === 'lookup' ? '无法读取缓存' : '生成失败')+' · '+error.message;
    } finally {
      clearTimeout(slowLookup);
      if (mode !== 'lookup') inProgress.delete(key);
      current.busy = '';
      showContent(current);
    }
  }

  function render(board, tasks) {
    const report = summarize(board,tasks,unit,anchor);
    const query = {unit,anchor,taskIds:tasks.filter(t=>t.status!=='deleted').map(t=>t.id)};
    // Never replace another date's report with a slow response from the prior view.
    const key = reportInput(report);
    view = {report,query,key,enabled:board.config.ai,agent:board.config.aiAgent || 'joycode'};
    $('periodDate').value = anchor;
    $('periodDate').min = '0001-01-01';
    $('periodPrev').disabled = report.start <= '0001-01-01';
    $('periodDate').max = dateKey(new Date());
    $('periodToday').textContent = periods[unit][1];
    $('periodNext').disabled = bounds(unit,anchor,1)[0] > dateKey(new Date());
    $('periodRange').textContent = report.range;
    $('reportTitle').textContent = '工作'+periods[unit][2];
    $('attention').innerHTML = attentionHtml(report,esc);
    showCalendar();
    if (view.enabled && report.groups.length) requestSummary(view,'lookup');
    else showContent(view);
  }

  function select(nextUnit,date) {
    if (date) anchor = date;
    else if (!unit || !nextUnit) anchor = dateKey(new Date());
    if (unit !== nextUnit) expandCalendar(false);
    unit = nextUnit;
    const hash = unit ? '#'+unit+(anchor === dateKey(new Date()) ? '' : '/'+anchor) : '';
    if (location.hash !== hash) history.replaceState(null,'',location.pathname+location.search+hash);
    month = anchor.slice(0,7);
    view = null;
    document.body.classList.toggle('show-progress',!!unit);
    for (const button of document.querySelectorAll('[data-period]')) {
      button.classList.toggle('active',button.dataset.period === unit);
      button.setAttribute('aria-pressed',String(button.dataset.period === unit));
    }
    renderAll();
    window.scrollTo(0,0);
  }

  $('tabbar').addEventListener('click', e=>{
    const tab = e.target.closest('[data-period]');
    if (tab) select(tab.dataset.period);
  });
  function expandCalendar(expanded) {
    $('toggleCalendar').setAttribute('aria-expanded',String(expanded));
    $('toggleCalendar').textContent=expanded?'收起日历':'展开日历';
  }
  $('toggleCalendar').onclick=()=>expandCalendar($('toggleCalendar').getAttribute('aria-expanded')!=='true');
  $('calendar').onclick = e=>{
    const day = e.target.closest('[data-calendar-date]');
    const shift = e.target.closest('[data-calendar-shift]');
    if (day && !day.disabled) {
      expandCalendar(false);
      select(unit,day.dataset.calendarDate);
    }
    if (shift && !shift.disabled) {
      month = bounds('month',month+'-01',Number(shift.dataset.calendarShift))[0].slice(0,7);
      if (unit==='month') select(unit,month+'-01');
      else showCalendar();
    }
  };
  $('periodDate').onchange = e=>{
    if (e.target.value && e.target.validity.valid) select(unit,e.target.value);
    else e.target.value = anchor;
  };
  $('periodToday').onclick = ()=>select(unit,dateKey(new Date()));
  $('recapBtn').onclick = ()=>select('day',dateKey(new Date()));
  for (const button of document.querySelectorAll('[data-shift]')) {
    button.onclick = ()=>select(unit,bounds(unit,anchor,Number(button.dataset.shift))[0]);
  }
  $('generateAI').onclick = ()=>{
    if (view && !view.busy) requestSummary(view,view.ai?'refresh':'generate');
  };
  $('copyReport').onclick = async ()=>{
    if (!view || $('copyReport').disabled) return;
    try {
      await navigator.clipboard.writeText(view.markdown);
      toast('已复制 Markdown '+periods[unit][2]);
    } catch {
      toast('复制失败，请允许浏览器访问剪贴板');
    }
  };
  function fromLocation() {
    const match = /^#(day|week|month)(?:\/(\d{4}-\d{2}-\d{2}))?$/.exec(location.hash);
    const day = match?.[2];
    if (day && (bounds('day',day)[0] !== day || day > dateKey(new Date()) || day < '0001-01-01')) return;
    select(match?.[1] || '',day || dateKey(new Date()));
  }
  if (location.hash) queueMicrotask(fromLocation);
  window.addEventListener('hashchange', fromLocation);
  return {render, get active(){return !!unit;}, today(){select(unit,dateKey(new Date()));}};
}
