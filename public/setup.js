const $ = id => document.getElementById(id);
const form = $('setup');
let second = false;
let busy = false;
let selectedRoots = [];
let detectedAgents = [];
let paths = {};
let revision = 0;
const fields = ['main', 'test', 'release', 'prefix', 'platform', 'mrTemplate', 'aiAgent'];

async function request(url, method = 'GET', body) {
  const init = { method };
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const response = await fetch(url, init);
  const data = await response.json();
  if (!response.ok) throw Error(data.error || '无法读取配置');
  return data;
}

function addRoots(paths) {
  for (const raw of paths) {
    const dir = String(raw || '').trim();
    if (dir && !selectedRoots.includes(dir)) selectedRoots.push(dir);
  }
  renderRoots();
}

function renderRoots() {
  const list = $('rootList');
  list.innerHTML = '';
  if (!selectedRoots.length) {
    const empty = document.createElement('div');
    empty.className = 'root-empty';
    empty.textContent = '尚未选择代码目录，点击上方「打开文件夹选择」添加';
    list.appendChild(empty);
    return;
  }
  for (const dir of selectedRoots) {
    const row = document.createElement('div');
    row.className = 'root-item';
    const span = document.createElement('span');
    span.className = 'root-path';
    span.textContent = dir;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'root-remove';
    btn.title = '移除目录';
    btn.textContent = '×';
    btn.onclick = () => {
      selectedRoots = selectedRoots.filter(item => item !== dir);
      renderRoots();
    };
    row.append(span, btn);
    list.appendChild(row);
  }
}

function renderSuggestions(list = []) {
  const box = $('suggestions');
  if (!list.length) {
    box.hidden = true;
    return;
  }
  box.innerHTML = '<span>本机检测目录：</span>';
  for (const dir of list) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip';
    btn.textContent = '+ ' + dir;
    btn.onclick = () => addRoots([dir]);
    box.appendChild(btn);
  }
  box.hidden = false;
}

function renderAgents(agents = []) {
  detectedAgents = agents;
  const select = $('aiAgent');
  const current = select.value || 'joycode';
  if (agents.length) {
    select.innerHTML = '';
    for (const a of agents) {
      const opt = document.createElement('option');
      opt.value = a.id;
      const tags = [];
      if (a.id === 'joycode') tags.push('默认');
      tags.push(a.available ? '已检测到' : '未检测到 CLI');
      opt.textContent = `${a.label}（${tags.join(' · ')}）`;
      select.appendChild(opt);
    }
    select.value = agents.some(a => a.id === current) ? current : 'joycode';
  }
  updateAgentHint();
}

function updateAgentHint() {
  const enabled = $('ai').checked;
  $('agentBox').hidden = !enabled;
  if (!enabled) return;
  const selected = $('aiAgent').value || 'joycode';
  const info = detectedAgents.find(a => a.id === selected);
  const name = selected === 'cursor' ? 'cursor-agent' : selected;
  $('agentPath').value = paths[selected] || '';
  $('agentPath').placeholder = '填写完整路径，留空恢复自动检测';
  $('pathHelp').textContent = '终端执行 command -v '+name+'，Windows 执行 where.exe '+name+'。仅填写可信的 CLI 文件路径。';
  $('agentHint').textContent = info?.available
    ? '已找到 '+info.path+'。尚未验证登录状态及报表能力。'
    : (info?.issue || '未找到 CLI')+'。可手动指定路径后重新检测。';
}

$('agentPath').oninput = () => {
  revision++;
  paths[$('aiAgent').value] = $('agentPath').value.trim();
  $('agentHint').textContent = '路径已更改，点击重新检测。';
};
$('recheck').onclick = async () => {
  const token = ++revision;
  $('recheck').disabled = true;
  $('agentHint').textContent = '正在检测本机 CLI…';
  try {
    const { agents } = await request('/api/agents','POST',{agentPaths:paths});
    if (token === revision) renderAgents(agents);
  } catch (err) {
    if (token === revision) $('agentHint').textContent = err.message;
  } finally {
    $('recheck').disabled = false;
  }
};

function showStep(rules) {
  second = rules;
  $('source').hidden = rules;
  $('rules').hidden = $('back').hidden = !rules;
  for (const section of form.querySelectorAll('section')) {
    for (const input of section.querySelectorAll('input,textarea,select')) input.disabled = section.hidden;
  }
  document.querySelectorAll('li').forEach((item, i) => {
    if (i === Number(rules)) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  });
  $('message').textContent = '';
  $('next').textContent = rules ? '保存并进入看板 →' : '识别仓库 →';
  updateAgentHint();
}

function values() {
  const pendingManual = $('manualInput').value.trim();
  if (pendingManual) {
    addRoots(pendingManual.split('\n'));
    $('manualInput').value = '';
  }
  return {
    roots: [...selectedRoots],
    emails: $('emails').value.split(/[,，\s]+/).filter(Boolean),
    linked: $('linked').checked,
    ai: $('ai').checked,
    agentPaths: paths,
    ...Object.fromEntries(fields.map(key => [key, $(key).value]))
  };
}

$('pickFolder').onclick = async () => {
  if (busy) return;
  const btn = $('pickFolder');
  const prevText = btn.textContent;
  btn.disabled = true;
  btn.textContent = '正在打开目录选择…';
  $('message').textContent = '';
  try {
    const res = await request('/api/pick-folder', 'POST', {});
    if (res.paths?.length) addRoots(res.paths);
  } catch (e) {
    $('message').textContent = e.message;
    $('manualBox').open = true;
  } finally {
    btn.disabled = false;
    btn.textContent = prevText;
  }
};

$('addManual').onclick = () => {
  const val = $('manualInput').value.trim();
  if (!val) return;
  addRoots(val.split('\n'));
  $('manualInput').value = '';
  $('message').textContent = '';
};

$('manualInput').onkeydown = (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('addManual').click();
  }
};

$('ai').onchange = updateAgentHint;
$('aiAgent').onchange = updateAgentHint;
$('back').onclick = () => showStep(false);

form.onsubmit = async event => {
  event.preventDefault();
  if (busy) return;
  const data = values();
  if (!data.roots.length) {
    $('message').textContent = '请先点击「打开文件夹选择」添加至少一个代码目录';
    return;
  }
  busy = $('back').disabled = $('next').disabled = true;
  $('message').textContent = '';
  $('next').textContent = second ? '正在扫描…' : '正在识别…';
  try {
    if (second) {
      await request('/api/config', 'PATCH', data);
      location.replace('/');
      return;
    }
    const { roots, emails, linked } = data;
    const result = await request('/api/preview', 'POST', { roots, emails, linked });
    $('summary').textContent = result.repoCount ? '已发现 ' + result.repoCount + ' 个仓库 · ' + result.worktrees + ' 个关联 Worktree' :
      '未发现 Git 仓库，可返回检查路径或继续手动管理任务';
    $('detected').textContent = emails.length ? '指定邮箱 · ' + emails.join('、') :
      result.identities.length ? '按仓库识别 · ' + result.identities.join('、') : '未识别邮箱，仅使用本地分支操作记录';
    showStep(true);
  } catch (e) {
    showStep(second);
    $('message').textContent = e.message;
  } finally {
    busy = $('back').disabled = $('next').disabled = false;
  }
};

try {
  const { config, identity, suggestions, agents } = await request('/api/config');
  $('identity').textContent = identity || '未设置，可使用仓库身份或填写邮箱';
  if (config.roots.length) {
    $('title').textContent = '工作区设置';
    $('cancel').hidden = false;
  }
  selectedRoots = [...config.roots];
  renderRoots();
  $('emails').value = config.emails.join(', ');
  for (const key of fields) $(key).value = config[key] || (key === 'aiAgent' ? 'joycode' : '');
  for (const key of ['linked', 'ai']) $(key).checked = config[key];
  renderSuggestions(suggestions);
  paths = config.agentPaths || {};
  renderAgents(agents);
  showStep(false);
  $('next').disabled = false;
} catch (e) {
  $('message').textContent = e.message;
}
