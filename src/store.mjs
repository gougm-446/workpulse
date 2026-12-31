import { defaults } from './config.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let currentDataDir = process.env.WORKPULSE_DATA_DIR
  ? path.resolve(process.env.WORKPULSE_DATA_DIR.replace(/^~(?=[/\\]|$)/, () => os.homedir()))
  : path.join(os.homedir(), '.workpulse');

export function setDataDir(dir) {
  const expanded = String(dir || '').trim().replace(/^~(?=[/\\]|$)/, () => os.homedir());
  if (!expanded) throw Error('请指定有效的数据目录');
  currentDataDir = path.resolve(expanded);
}

export function getDataDir() {
  return currentDataDir;
}

export function getStateFile() {
  return path.join(currentDataDir, 'state.json');
}

export function getSnapshotPath() {
  return path.join(currentDataDir, 'CURRENT-TASKS.md');
}

const DEFAULT_STATE = {
  config: defaults,
  overrides: {}, // taskId -> { title?, status?, category?, nextStep?, blocker?, groupLabel?, updatedAt }
  notes: {}, // taskId -> Array<{ id, text, createdAt }>
  manualTasks: [], // Array<{ id, title, status, category, nextStep, blocker, createdAt, updatedAt }>
  dailyLogs: [], // Array<{ taskId, createdAt, changes }>
};

export function ensureDataDir() {
  fs.mkdirSync(currentDataDir, { recursive: true, mode: 0o700 });
}

export function loadState() {
  ensureDataDir();
  const stateFile = getStateFile();
  if (!fs.existsSync(stateFile)) {
    return structuredClone(DEFAULT_STATE);
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    return {
      config: { ...DEFAULT_STATE.config, ...(parsed.config || {}) },
      overrides: parsed.overrides || {},
      notes: parsed.notes || {},
      manualTasks: Array.isArray(parsed.manualTasks) ? parsed.manualTasks : [],
      dailyLogs: Array.isArray(parsed.dailyLogs) ? parsed.dailyLogs : [],
    };
  } catch {
    throw Error('无法读取工作台数据，请检查或恢复 state.json');
  }
}

export function saveState(state) {
  ensureDataDir();
  const stateFile = getStateFile();
  const temp = stateFile + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(temp, stateFile);
}

export function mergeScannedWithState(scanResult, state) {
  const mergedTasks = [];

  for (const t of scanResult.tasks) {
    const ov = state.overrides[t.id] || {};
    const status = ov.status || t.autoStatus;
    const notes = state.notes[t.id] || [];
    const latestNoteMs = notes[0]?.createdAt ? Date.parse(notes[0].createdAt) : 0;
    const lastActivityMs = Math.max(t.lastActivityMs || 0, latestNoteMs);

    mergedTasks.push({
      ...t,
      groupLabel: ov.groupLabel || '',
      title: ov.title || t.autoTitle,
      status, // 'focus' | 'in_progress' | 'waiting' | 'done' | 'stale' | 'archived'
      category: ov.category || t.autoCategory,
      nextStep: ov.nextStep ?? t.requirement?.nextAction ?? '',
      blocker: ov.blocker || '',
      notes,
      isManual: false,
      lastEdit: ov.updatedAt,
      lastActivityMs,
      lastActivityIso: lastActivityMs ? new Date(lastActivityMs).toISOString() : t.lastActivityIso,
    });
  }

  for (const m of state.manualTasks) {
    const notes = state.notes[m.id] || [];
    const latestNoteMs = notes[0]?.createdAt ? Date.parse(notes[0].createdAt) : 0;
    const lastActivityMs = Math.max(Date.parse(m.updatedAt || m.createdAt) || 0, latestNoteMs);

    mergedTasks.push({
      id: m.id,
      topicKey: m.id,
      source: 'manual',
      autoTitle: m.title,
      autoStatus: m.status || 'in_progress',
      autoCategory: m.category || 'other',
      groupLabel: m.groupLabel || '',
      title: m.title,
      status: m.status || 'in_progress',
      category: m.category || 'other',
      nextStep: m.nextStep || '',
      blocker: m.blocker || '',
      repos: [],
      totalDirty: 0,
      totalUnpushed: 0,
      canSubmitCode: false,
      agentSessions: [],
      worktrees: [],
      recentCommits: [],
      requirement: null,
      notes,
      isManual: true,
      createdAt: m.createdAt,
      lastEdit: m.updatedAt,
      lastActivityMs,
      lastActivityIso: lastActivityMs ? new Date(lastActivityMs).toISOString() : null,
    });
  }

  mergedTasks.sort((a, b) => (b.lastActivityMs || 0) - (a.lastActivityMs || 0));

  return {
    scannedAt: scanResult.scannedAt,
    rootDir: scanResult.rootDir,
    config: state.config,
    tasks: mergedTasks,
    allRecentCommits: scanResult.allRecentCommits,
    localCommits: scanResult.localCommits,
    dailyLogs: state.dailyLogs,
  };
}

export function writeMarkdownSnapshot(board) {
  ensureDataDir();
  const statusLabels = [
    ['focus', '🎯 当前主线'],
    ['in_progress', '🔥 推进中'],
    ['waiting', '⏳ 等待评审 / 外部'],
    ['done', '✅ 已收尾'],
  ];

  const lines = [
    `# 当前工作任务台账（WorkPulse 自动同步）`,
    ``,
    `- 更新时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
    `- 扫描目录：\`${board.rootDir}\``,
    ``,
  ];

  for (const [key, label] of statusLabels) {
    const list = board.tasks.filter((t) => t.status === key);
    if (list.length === 0) continue;
    lines.push(`## ${label} (${list.length})`);
    lines.push('');
    for (const t of list) {
      const repos = t.repos.length ? ` \`[${t.repos.join(', ')}]\`` : '';
      lines.push(`- **${t.title}**${repos}`);
      if (t.nextStep) lines.push(`  - 下一步：${t.nextStep}`);
      if (t.blocker) lines.push(`  - 卡点：${t.blocker}`);
      if (t.notes?.[0]) {
        const d = t.notes[0].createdAt.slice(0, 16).replace('T', ' ');
        lines.push(`  - 最新进度（${d}）：${t.notes[0].text}`);
      }
    }
    lines.push('');
  }

  fs.writeFileSync(getSnapshotPath(), lines.join('\n'), { mode: 0o600 });
}
