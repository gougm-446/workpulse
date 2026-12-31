const $ = id => document.getElementById(id);
const form = $('setup');
let second = false;
let busy = false;
let selectedRoots = [];
let detectedAgents = [];
let paths = {};
let revision = 0;
let checkedPaths = {};
let agentBusy = false;
let joyResult = null;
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
  checkedPaths = { ...paths };
  const select = $('aiAgent');
  const current = select.value || 'joycode';
  if (agents.length) {
    select.innerHTML = '';
    for (const a of agents) {
      const opt = document.createElement('option');
      opt.value = a.id;
      const tags = [];
      if (a.id === 'joycode') tags.push('默认');
      tags.push(a.available ? '已找到 CLI' : a.desktopInstalled ? '已找到桌面端' : '未检测到 CLI');
      opt.textContent = `${a.label}（${tags.join(' · ')}）`;
      select.appendChild(opt);
    }
    select.value = agents.some(a => a.id === current) ? current : 'joycode';
  }
  updateAgentHint();
}

function updateAgentHint() {
  $('agentBox').hidden = !$('ai').checked;
  if (!$('ai').checked) return;
  const selected = $('aiAgent').value || 'joycode';
  const joy = selected === 'joycode';
  const info = detectedAgents.find(a => a.id === selected);
  const name = joy ? 'joycode-cli' : selected === 'antigravity' ? 'agy' : selected === 'cursor' ? 'cursor-agent' : selected;
  const changed = (paths[selected] || '') !== (checkedPaths[selected] || '');
  const install = joy && !info?.available && !paths.joycode && !changed;
  const login = joy && !!joyResult?.needsLogin;
  if (document.activeElement !== $('agentPath')) $('agentPath').value = paths[selected] || '';
  $('agentPath').placeholder = '填写 CLI 文件路径，或直接选择/粘贴 Agent 安装目录';
  $('pathHelp').textContent = '可直接点右侧「选择目录」选中 Agent 文件夹（如 ~/.joycode、~/.local/bin、nvm bin 目录），系统会自动向下查找 '+name+'；也可填完整文件路径。';
  $('joyStatus').hidden = !joy;
  $('joyLogin').hidden = !login;
  const repair = joy && !changed && !login && !paths.joycode && info?.available && joyResult?.ok === false;
  $('joyRepair').hidden = !repair;
  $('joyRepair').textContent = info?.managed ? '重装专用 CLI 并测试' : '安装专用 CLI 并测试';
  $('joyLoginHelp').hidden = !login || !info?.path;
  if (login && info?.path) {
    const windows = /^[a-z]:/i.test(info.path);
    const file = windows ? info.path.replaceAll("'", "''") : info.path.replaceAll("'", "'\\''");
    $('joyLoginHelp').textContent = '若未自动打开登录页，可在'+(windows ? ' PowerShell ' : '终端')+'运行 '+(windows ? '& ' : '')+"'"+file+"' login，完成后点击「测试连接」。";
  }
  $('joyConnect').hidden = !joy || changed || (!info?.available && !install);
  $('joyConnect').textContent = install ? '一键接入 JoyCode' : '测试连接';
  $('joyNotice').hidden = $('joyConnect').hidden;
  $('agentHint').removeAttribute('data-state');
  if (joy) {
    $('desktopState').textContent = info?.desktopInstalled ? '已识别桌面端' : '未发现桌面端';
    $('cliState').textContent = changed ? 'CLI 待检测' : !info?.available ? '未找到 CLI' : info.managed ? '专用 CLI 已安装' : '已找到 CLI';
    $('modelState').textContent = joyResult?.verified ? '模型可用' : login ? '需登录' : '模型未验证';
    $('modelState').classList.toggle('verified', !!joyResult?.verified);
    $('joyNotice').textContent = (install || repair
      ? '需企业网络和 Node.js 22.22+。将从企业 npm 安装 @joycode/joycode-cli 到 WorkPulse 专用目录，不修改全局配置，可能需要几分钟。'
      : '') + '测试仅发送虚构示例，不发送任务，可能消耗模型额度。';
  }
  if (changed) {
    $('agentHint').textContent = '路径已更改，请重新检测。';
  } else if (joy && joyResult) {
    $('agentHint').dataset.state = joyResult.ok ? 'success' : 'error';
    $('agentHint').textContent = joyResult.message;
  } else if (install) {
    $('agentHint').textContent = info?.desktopInstalled
      ? '看板通过 JoyCode CLI 生成报告。首次接入时可能需要单独登录。'
      : '可直接接入 JoyCode 命令行工具，无需安装桌面应用。';
  } else {
    $('agentHint').textContent = info?.available
      ? '已找到 '+info.path+(joy ? '' : '。尚未验证登录状态及报表能力。')
      : (info?.issue || '未找到 CLI')+'。可手动指定路径后重新检测。';
  }
}

function agentChanged() {
  revision++;
  joyResult = null;
  updateAgentHint();
}

$('agentPath').oninput = () => {
  paths[$('aiAgent').value] = $('agentPath').value.trim();
  agentChanged();
};

$('pickAgentDir').onclick = async () => {
  if (busy || agentBusy) return;
  const btn = $('pickAgentDir');
  const prev = btn.textContent;
  btn.disabled = true;
  btn.textContent = '选择中…';
  try {
    const res = await request('/api/pick-folder', 'POST', {});
    if (res.paths?.length) {
      const selected = $('aiAgent').value || 'joycode';
      paths[selected] = res.paths[0];
      $('agentPath').value = res.paths[0];
      agentChanged();
      await agentAction('recheck');
    }
  } catch (err) {
    $('agentHint').dataset.state = 'error';
    $('agentHint').textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = prev;
  }
};

async function agentAction(action) {
  if (agentBusy || busy) return;
  const token = ++revision;
  const recheck = action === 'recheck';
  const login = action === 'login';
  const repair = action === 'repair';
  const install = repair || action === 'connect' && !paths.joycode && !detectedAgents.find(a => a.id === 'joycode')?.available;
  const endpoint = recheck ? '/api/agents' : login ? '/api/joycode/login' : '/api/joycode/connect';
  const body = { agentPaths: paths };
  if (!login && !recheck) body.install = install;
  if (repair) body.repair = true;
  agentBusy = true;
  $('next').disabled = $('back').disabled = true;
  joyResult = null;
  updateAgentHint();
  for (const button of document.querySelectorAll('.agent-actions button')) button.disabled = true;
  $('agentHint').textContent = recheck ? '正在检测本机 CLI…' : login ? '请在浏览器完成登录，最多等待 2 分钟…' :
    install ? '正在安装 JoyCode CLI 并测试连接…' : '正在用虚构示例测试连接…';
  try {
    const result = await request(endpoint, 'POST', body);
    if (token !== revision) return;
    if (!recheck) {
      joyResult = {
        ...result, verified: !login && result.ok, needsLogin: result.needsLogin || (login && !result.ok),
        message: result.message + (login && result.ok ? ' 请点击「测试连接」验证模型。' : '')
      };
    }
    renderAgents(result.agents);
  } catch (err) {
    if (token !== revision) return;
    if (login) joyResult = { needsLogin: true, message: err.message };
    updateAgentHint();
    $('agentHint').dataset.state = 'error';
    $('agentHint').textContent = err.message;
  } finally {
    agentBusy = false;
    $('next').disabled = $('back').disabled = false;
    for (const button of document.querySelectorAll('.agent-actions button')) button.disabled = false;
  }
}
$('recheck').onclick = () => agentAction('recheck');
$('joyConnect').onclick = () => agentAction('connect');
$('joyRepair').onclick = () => agentAction('repair');
$('joyLogin').onclick = () => agentAction('login');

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

function selectedAgentSources() {
  return [...document.querySelectorAll('input[name="agentSource"]:checked')].map((el) => el.value);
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
    scanDepth: Number($('scanDepth').value) || 6,
    agentSources: selectedAgentSources(),
    agentScopeAll: $('agentScopeAll').checked,
    agentDays: Number($('agentDays').value) || 14,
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

$('ai').onchange = agentChanged;
$('aiAgent').onchange = agentChanged;
$('back').onclick = () => showStep(false);

form.onsubmit = async event => {
  event.preventDefault();
  if (busy || agentBusy) return;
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
    const { roots, emails, linked, scanDepth, agentSources, agentScopeAll, agentDays } = data;
    const result = await request('/api/preview', 'POST', { roots, emails, linked, scanDepth, agentSources, agentScopeAll, agentDays });
    const parts = [];
    if (result.repoCount) parts.push('已发现 ' + result.repoCount + ' 个仓库 · ' + result.worktrees + ' 个关联 Worktree');
    if (agentSources.length) parts.push((result.agentSessionCount || 0) + ' 条 Agent 对话');
    $('summary').textContent = parts.length
      ? parts.join(' · ')
      : '未发现 Git 仓库，可调大扫描深度、返回检查路径或继续手动管理任务';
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
  for (const key of ['linked', 'ai', 'agentScopeAll']) $(key).checked = Boolean(config[key]);
  $('scanDepth').value = String(config.scanDepth || 6);
  $('agentDays').value = String(config.agentDays || 14);
  const enabledSources = new Set(Array.isArray(config.agentSources) ? config.agentSources : []);
  for (const el of document.querySelectorAll('input[name="agentSource"]')) {
    el.checked = enabledSources.has(el.value);
  }
  renderSuggestions(suggestions);
  paths = config.agentPaths || {};
  renderAgents(agents);
  const jumpToAI = location.hash === '#ai' && selectedRoots.length > 0;
  showStep(jumpToAI);
  if (jumpToAI) $('aiCard').scrollIntoView({block: 'center'});
  $('next').disabled = false;
} catch (e) {
  $('message').textContent = e.message;
}
