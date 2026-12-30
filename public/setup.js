const $ = id=>document.getElementById(id);
const form = $('setup');
let second = false;
let busy = false;
const fields = ['main','test','release','prefix','platform'];

async function request(url,method='GET',body) {
  const init = {method};
  if (body !== undefined) {
    init.headers = {'Content-Type':'application/json'};
    init.body = JSON.stringify(body);
  }
  const response = await fetch(url,init);
  const data = await response.json();
  if (!response.ok) throw Error(data.error || '无法读取配置');
  return data;
}

function showStep(rules) {
  second = rules;
  $('source').hidden = rules;
  $('rules').hidden = $('back').hidden = !rules;
  for (const section of form.querySelectorAll('section')) {
    for (const input of section.querySelectorAll('input,textarea,select')) input.disabled = section.hidden;
  }
  document.querySelectorAll('li').forEach((item,i)=>{
    if (i===Number(rules)) item.setAttribute('aria-current','step');
    else item.removeAttribute('aria-current');
  });
  $('message').textContent = '';
  $('next').textContent = rules ? '保存并进入看板 →' : '识别仓库 →';
}

function values() {
  return {
    roots:$('roots').value.split('\n').map(s=>s.trim()).filter(Boolean),
    emails:$('emails').value.split(/[,，\s]+/).filter(Boolean),
    linked:$('linked').checked, ai:$('ai').checked,
    ...Object.fromEntries(fields.map(key=>[key,$(key).value]))
  };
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
    btn.onclick = () => {
      const current = $('roots').value.split('\n').map(s=>s.trim()).filter(Boolean);
      if (!current.includes(dir)) {
        $('roots').value = [...current, dir].join('\n');
      }
      $('roots').focus();
    };
    box.appendChild(btn);
  }
  box.hidden = false;
}

$('back').onclick = ()=>showStep(false);
form.onsubmit = async event=>{
  event.preventDefault();
  if (busy) return;
  const data = values();
  busy = $('back').disabled = $('next').disabled = true;
  $('message').textContent = '';
  $('next').textContent = second ? '正在扫描…' : '正在识别…';
  try {
    if (second) {
      await request('/api/config','PATCH',data);
      location.replace('/');
      return;
    }
    const {roots,emails,linked} = data;
    const result = await request('/api/preview','POST',{roots,emails,linked});
    $('summary').textContent = result.repoCount ? '已发现 '+result.repoCount+' 个仓库 · '+result.worktrees+' 个关联 Worktree' :
      '未发现 Git 仓库，可返回检查路径或继续手动管理任务';
    $('detected').textContent = emails.length ? '指定邮箱 · '+emails.join('、') :
      result.identities.length ? '按仓库识别 · '+result.identities.join('、') : '未识别邮箱，仅使用本地分支操作记录';
    showStep(true);
  } catch (e) {
    showStep(second);
    $('message').textContent = e.message;
  } finally {
    busy = $('back').disabled = $('next').disabled = false;
  }
};

try {
  const {config,identity,suggestions} = await request('/api/config');
  $('identity').textContent = identity || '未设置，可使用仓库身份或填写邮箱';
  if (config.roots.length) {
    $('title').textContent = '工作区设置';
    $('cancel').hidden = false;
  }
  $('roots').value = config.roots.join('\n');
  $('emails').value = config.emails.join(', ');
  for (const key of fields) $(key).value = config[key];
  for (const key of ['linked','ai']) $(key).checked = config[key];
  renderSuggestions(suggestions);
  showStep(false);
  $('next').disabled = false;
} catch (e) {
  $('message').textContent = e.message;
}
