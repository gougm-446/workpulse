import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { SESSION_AGENTS } from './config.mjs';

const require = createRequire(import.meta.url);
let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  // Node < 22.5 without built-in sqlite falls back to transcript parsing
}

const AGENT_LABELS = Object.fromEntries(SESSION_AGENTS.map((a) => [a.id, a.label]));

function safeRealpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return p ? path.resolve(p) : '';
  }
}

function safeStat(p) {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

function readHead(filePath, maxBytes = 32768) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(maxBytes);
    const bytes = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, bytes).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function isIgnoredTempPath(dir, roots = []) {
  if (!dir) return false;
  if (roots.some((r) => pathWithin(dir, r))) return false;
  const norm = dir.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
  const sysTmp = os.tmpdir().replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
  const realTmp = safeRealpath(os.tmpdir()).replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
  if (norm === '/tmp' || norm === '/private/tmp' || norm === sysTmp || norm === realTmp) return true;
  const inSysTmp =
    norm.startsWith('/tmp/') ||
    norm.startsWith('/private/tmp/') ||
    (sysTmp && norm.startsWith(sysTmp + '/')) ||
    (realTmp && norm.startsWith(realTmp + '/'));
  if (!inSysTmp) return false;
  const base = path.basename(norm);
  return /^workpulse[-_.]/.test(base) || /^joycode[-_.]/.test(base) || /^codex[-_.]/.test(base);
}

function isWorkPulseInternalPrompt(text = '') {
  return (
    (/WorkPulse/i.test(text) && /(虚构示例|脱敏后的任务|只输出中文总结|日报|周报|月报|测试连接)/.test(text)) ||
    /仅输出一个合法\s*JSON\s*对象.*check\s*字段等于\s*WP-/i.test(text)
  );
}

function cleanSessionTitle(raw = '') {
  let s = String(raw || '')
    .replace(/<\/?USER_REQUEST>/gi, ' ')
    .replace(/<\/?ADDITIONAL_METADATA>[\s\S]*$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  if (s.length > 80) s = s.slice(0, 80).trim() + '…';
  return s;
}

function pathWithin(child, parent) {
  if (!child || !parent) return false;
  const c = safeRealpath(child);
  const p = safeRealpath(parent);
  if (!c || !p) return false;
  return c === p || c.startsWith(p + path.sep);
}

function matchesRoots(session, roots, knownPaths) {
  const candidates = [session.cwd, ...(session.workspaceRoots || [])].filter(Boolean);
  for (const dir of candidates) {
    if (roots.some((r) => pathWithin(dir, r) || pathWithin(r, dir))) return true;
    if (knownPaths?.some((kp) => pathWithin(dir, kp))) return true;
  }
  if (session.mentionedPaths?.length) {
    for (const dir of session.mentionedPaths) {
      if (roots.some((r) => pathWithin(dir, r))) return true;
    }
  }
  return false;
}

function walkJsonlFiles(dir, cutoffMs, maxDepth = 4) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  function walk(cur, depth) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      if (e.isDirectory()) {
        walk(full, depth + 1);
      } else if (e.isFile() && e.name.endsWith('.jsonl')) {
        const st = safeStat(full);
        if (st && st.mtimeMs >= cutoffMs) {
          out.push({ path: full, mtimeMs: st.mtimeMs });
        }
      }
    }
  }
  walk(dir, 0);
  return out;
}

function readCodexLikeIndex(indexPath) {
  const map = new Map();
  if (!fs.existsSync(indexPath)) return map;
  try {
    const raw = fs.readFileSync(indexPath, 'utf8');
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line);
        if (!obj?.id) continue;
        const updatedMs = obj.updated_at ? Date.parse(obj.updated_at) : 0;
        const prev = map.get(obj.id);
        if (!prev || updatedMs >= prev.updatedMs) {
          map.set(obj.id, {
            title: cleanSessionTitle(obj.thread_name || ''),
            updatedMs: Number.isFinite(updatedMs) ? updatedMs : 0,
          });
        }
      } catch { /* skip malformed line */ }
    }
  } catch { /* ignore */ }
  return map;
}

function extractFirstUserPromptFromCodexHead(head) {
  for (const line of head.split('\n')) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line);
      if (obj.type === 'event_msg' && obj.payload?.type === 'user_message' && obj.payload?.message) {
        return obj.payload.message;
      }
      if (obj.type === 'response_item' && obj.payload?.type === 'message' && obj.payload?.role === 'user') {
        const parts = Array.isArray(obj.payload.content) ? obj.payload.content : [];
        const txt = parts
          .filter((p) => p && (p.type === 'input_text' || p.type === 'text') && p.text)
          .map((p) => p.text)
          .join('\n')
          .trim();
        if (txt && !txt.startsWith('# AGENTS.md') && !txt.startsWith('<environment_context>') && !txt.startsWith('<permissions')) {
          return txt;
        }
      }
    } catch { /* truncated last line is expected */ }
  }
  return '';
}

function detectCodexFileMutation(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    if (raw.includes('"apply_patch"') || raw.includes('*** Update File:') || raw.includes('*** Add File:')) {
      return true;
    }
    if (!raw.includes('"function_call"') && !raw.includes('"custom_tool_call"')) {
      return false;
    }
    return GIT_MUTATION_CMD_RE.test(raw) || /\b(?:sed\s+-i|cat\s+>|tee\s+|cp\s+|mv\s+)\b/.test(raw);
  } catch {
    return false;
  }
}

function scanCodexLikeAgent(agentId, baseDir, cutoffMs, roots) {
  const indexMap = readCodexLikeIndex(path.join(baseDir, 'session_index.jsonl'));
  const files = walkJsonlFiles(path.join(baseDir, 'sessions'), cutoffMs, 4);
  const byId = new Map();

  for (const file of files) {
    const head = readHead(file.path, 48 * 1024);
    if (!head) continue;
    const firstLine = head.split('\n', 1)[0];
    let meta;
    try {
      meta = JSON.parse(firstLine);
    } catch {
      continue;
    }
    if (meta?.type !== 'session_meta' || !meta.payload) continue;
    const p = meta.payload;
    if (p.source && typeof p.source === 'object' && p.source.subagent) continue;
    const id = p.session_id || p.id;
    if (!id) continue;
    const cwd = typeof p.cwd === 'string' ? p.cwd : '';
    if (isIgnoredTempPath(cwd, roots)) continue;

    const idx = indexMap.get(id);
    const rawPrompt = extractFirstUserPromptFromCodexHead(head);
    if (isWorkPulseInternalPrompt(rawPrompt)) continue;

    const title = idx?.title || cleanSessionTitle(rawPrompt);
    if (!title) continue;

    const metaTs = p.timestamp ? Date.parse(p.timestamp) : 0;
    const lastActivityMs = Math.max(file.mtimeMs, idx?.updatedMs || 0, Number.isFinite(metaTs) ? metaTs : 0);
    if (lastActivityMs < cutoffMs) continue;

    const prev = byId.get(id);
    if (prev && prev.lastActivityMs >= lastActivityMs) continue;

    const workspaceRoots = Array.isArray(p.runtime_workspace_roots)
      ? p.runtime_workspace_roots.filter((x) => typeof x === 'string' && !isIgnoredTempPath(x, roots))
      : [];
    const branch = p.git?.branch || '';
    const isSpecificDevBranch = Boolean(branch && !GENERIC_BRANCHES.has(branch));
    const hasCodeMutation = isSpecificDevBranch || detectCodexFileMutation(file.path);

    byId.set(id, {
      id,
      agent: agentId,
      agentLabel: AGENT_LABELS[agentId] || agentId,
      title,
      cwd,
      workspaceRoots,
      hasCodeMutation,
      mutatedPaths: hasCodeMutation && cwd ? [cwd] : [],
      branch,
      sessionPath: file.path,
      lastActivityMs,
      lastActivityIso: new Date(lastActivityMs).toISOString(),
    });
  }

  return [...byId.values()];
}

function readAntigravitySummaryDb(homeDir) {
  const map = new Map();
  if (!DatabaseSync) return map;
  const dbPath = path.join(homeDir, '.gemini', 'antigravity', 'conversation_summaries.db');
  if (!fs.existsSync(dbPath)) return map;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare(`
      SELECT conversation_id, title, workspace_uris, last_modified_time, parent_conversation_id
      FROM conversation_summaries
    `).all();
    for (const row of rows) {
      if (!row?.conversation_id) continue;
      const uris = String(row.workspace_uris || '')
        .split(/[\n,]+/)
        .map((u) => u.trim())
        .filter(Boolean)
        .map((u) => {
          if (u.startsWith('file://')) {
            try { return decodeURIComponent(new URL(u).pathname); } catch { return ''; }
          }
          return u.startsWith('/') ? u : '';
        })
        .filter(Boolean);
      const ts = row.last_modified_time ? Date.parse(String(row.last_modified_time).replace(' ', 'T')) : 0;
      map.set(row.conversation_id, {
        title: cleanSessionTitle(row.title || ''),
        workspaceRoots: uris,
        lastModifiedMs: Number.isFinite(ts) ? ts : 0,
        parentId: String(row.parent_conversation_id || ''),
      });
    }
  } catch {
    // Ignore locked/unreadable db and fall back to transcript
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
  return map;
}

function readTail(filePath, maxBytes = 65536) {
  let fd;
  try {
    const st = fs.statSync(filePath);
    const size = st.size;
    const len = Math.min(size, maxBytes);
    const start = Math.max(0, size - len);
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(len);
    const bytes = fs.readSync(fd, buf, 0, len, start);
    return buf.subarray(0, bytes).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function countOccurrences(text, needle) {
  if (!text || !needle) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = text.indexOf(needle, pos)) !== -1) {
    count += 1;
    pos += needle.length;
  }
  return count;
}

function readSampleText(filePath, maxFullBytes = 2 * 1024 * 1024) {
  try {
    const st = fs.statSync(filePath);
    if (st.size <= maxFullBytes) {
      return { full: fs.readFileSync(filePath, 'utf8'), head: '', tail: '' };
    }
    const head = readHead(filePath, 64 * 1024);
    const tail = readTail(filePath, 128 * 1024);
    return { full: head + '\n' + tail, head, tail };
  } catch {
    return { full: '', head: '', tail: '' };
  }
}

const GENERIC_BRANCHES = new Set([
  'DETACHED', 'HEAD', 'main', 'master', 'test', 'release', 'develop', 'dev', 'trunk', 'pre', 'prod',
]);

const ANTIGRAVITY_WRITE_TOOLS = new Set([
  'edit_file', 'write_file', 'replace_file_content', 'multi_replace_file_content',
]);

const GIT_MUTATION_CMD_RE = /\bgit\s+(?:-[^\s]+\s+(?:"[^"]+"|'[^']+'|\S+)\s+)*(?:worktree\s+add|checkout\s+-b|switch\s+-c|commit\b|merge\b|cherry-pick\b)/;

function unquote(s = '') {
  return String(s).trim().replace(/^["']+|["']+$/g, '');
}

function findBestKnownPathForTarget(targetPath, sortedKnownPaths) {
  if (!targetPath) return '';
  const cleanTarget = unquote(targetPath);
  if (!cleanTarget.startsWith('/')) return '';
  if (
    cleanTarget.includes('/.gemini/') ||
    cleanTarget.includes('/.codex/') ||
    cleanTarget.includes('/.joycode/') ||
    cleanTarget.includes('/.workpulse/')
  ) {
    return '';
  }
  for (const kp of sortedKnownPaths) {
    if (cleanTarget === kp || cleanTarget.startsWith(kp + '/')) {
      return kp;
    }
  }
  return '';
}

/**
 * Extract ONLY worktrees where this Antigravity conversation genuinely wrote files
 * or created/switched/committed git branches — ordered from most-recently-operated to oldest.
 * Pure read-only inspection (`read_file`, `git log`, `git worktree list`, etc.) produces ZERO matches.
 */
function extractAntigravityCodeMutations(transcriptPath, knownPaths = [], knownBranches = new Map()) {
  if (!fs.existsSync(transcriptPath)) return [];
  let raw = '';
  try {
    raw = fs.readFileSync(transcriptPath, 'utf8');
  } catch {
    return [];
  }

  // Sort known paths longest-first so nested worktrees match before outer workspace roots
  const sortedKnownPaths = [...new Set([...knownPaths, ...knownBranches.values()].filter(Boolean))]
    .sort((a, b) => b.length - a.length);

  const validBranches = [];
  for (const [branch, wtPath] of knownBranches) {
    if (!branch || GENERIC_BRANCHES.has(branch) || branch.length < 6 || !wtPath) continue;
    validBranches.push([branch, wtPath]);
  }
  validBranches.sort((a, b) => b[0].length - a[0].length);

  const lastStepByPath = new Map();
  let stepSeq = 0;

  for (const line of raw.split('\n')) {
    if (!line.includes('"tool_calls"')) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    const calls = obj?.tool_calls;
    if (!Array.isArray(calls)) continue;

    for (const tc of calls) {
      stepSeq += 1;
      const name = tc?.name || '';
      const args = tc?.args || {};

      if (ANTIGRAVITY_WRITE_TOOLS.has(name)) {
        const target = args.Path || args.TargetFile || '';
        const matched = findBestKnownPathForTarget(target, sortedKnownPaths);
        if (matched) lastStepByPath.set(matched, stepSeq);
      } else if (name === 'run_command') {
        const cmd = unquote(args.CommandLine || '');
        if (!cmd || !GIT_MUTATION_CMD_RE.test(cmd)) continue;

        // Match explicit target worktree path or newly created/checked-out branch in this mutating git command
        let matchedInCmd = false;
        for (const kp of sortedKnownPaths) {
          const idx = cmd.indexOf(kp);
          if (idx === -1) continue;
          // Ignore source repo of `git -C <repo> worktree add ... <newWorktreePath>` when <newWorktreePath> is also present
          const after = cmd.slice(idx + kp.length);
          if (/^\s+worktree\s+add\b/.test(after) || (cmd.includes('worktree add') && cmd.indexOf('worktree add') > idx)) {
            continue;
          }
          const nextChar = after[0] || ' ';
          if (/[\s"'`<>)\]},/:;|&\\]/.test(nextChar)) {
            lastStepByPath.set(kp, stepSeq);
            matchedInCmd = true;
          }
        }
        if (!matchedInCmd) {
          for (const [branch, wtPath] of validBranches) {
            if (cmd.includes(branch)) {
              lastStepByPath.set(wtPath, stepSeq);
              break;
            }
          }
        }
      }
    }
  }

  return [...lastStepByPath.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([wtPath]) => wtPath);
}

function scanAntigravitySessions(homeDir, cutoffMs, roots, knownPaths = [], knownBranches = new Map()) {
  const brainDir = path.join(homeDir, '.gemini', 'antigravity', 'brain');
  if (!fs.existsSync(brainDir)) return [];
  const dbMap = readAntigravitySummaryDb(homeDir);
  let entries;
  try {
    entries = fs.readdirSync(brainDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const results = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const dbMeta = dbMap.get(e.name);
    // Skip internal subagent conversations (browser, image-generator, etc.)
    if (dbMeta?.parentId) continue;

    const convDir = path.join(brainDir, e.name);
    const transcriptPath = path.join(convDir, '.system_generated', 'logs', 'transcript.jsonl');
    const st = safeStat(transcriptPath) || safeStat(convDir);
    let lastActivityMs = Math.max(st?.mtimeMs || 0, dbMeta?.lastModifiedMs || 0);
    if (!lastActivityMs || lastActivityMs < cutoffMs) continue;

    let title = dbMeta?.title || '';
    let cwd = dbMeta?.workspaceRoots?.[0] || '';
    let branch = '';
    let mutatedPaths = [];
    const workspaceRoots = dbMeta?.workspaceRoots ? [...dbMeta.workspaceRoots] : [];
    const mentionedPaths = [];

    if (fs.existsSync(transcriptPath)) {
      const head = readHead(transcriptPath, 48 * 1024);

      for (const line of head.split('\n')) {
        if (!line.trim()) continue;
        try {
          const obj = JSON.parse(line);
          if (obj.created_at) {
            const ts = Date.parse(obj.created_at);
            if (Number.isFinite(ts) && ts > lastActivityMs) lastActivityMs = ts;
          }
          if (obj.type === 'USER_INPUT' && obj.source === 'USER_EXPLICIT' && typeof obj.content === 'string') {
            if (isWorkPulseInternalPrompt(obj.content)) {
              title = '__SKIP__';
              break;
            }
            if (!title) title = cleanSessionTitle(obj.content);
          }
          if (!cwd && typeof obj.cwd === 'string' && !isIgnoredTempPath(obj.cwd, roots)) {
            cwd = obj.cwd;
          }
        } catch { /* ignore truncated line */ }
      }

      if (title !== '__SKIP__') {
        mutatedPaths = extractAntigravityCodeMutations(transcriptPath, knownPaths, knownBranches);
        if (mutatedPaths.length) {
          cwd = mutatedPaths[0];
          mentionedPaths.push(...mutatedPaths);
          for (const [b, p] of knownBranches) {
            if (p === mutatedPaths[0]) {
              branch = b;
              break;
            }
          }
        }
      }
    }

    if (!title || title === '__SKIP__') continue;

    results.push({
      id: e.name,
      agent: 'antigravity',
      agentLabel: AGENT_LABELS.antigravity,
      title,
      cwd,
      workspaceRoots,
      mentionedPaths,
      hasCodeMutation: mutatedPaths.length > 0,
      mutatedPaths,
      branch,
      sessionPath: convDir,
      lastActivityMs,
      lastActivityIso: new Date(lastActivityMs).toISOString(),
    });
  }

  return results;
}

function scanClaudeSessions(homeDir, cutoffMs, roots) {
  const historyPath = path.join(homeDir, '.claude', 'history.jsonl');
  if (!fs.existsSync(historyPath)) return [];
  const byId = new Map();
  try {
    const raw = fs.readFileSync(historyPath, 'utf8');
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line);
        const id = obj?.sessionId;
        if (!id) continue;
        const ts = typeof obj.timestamp === 'number' ? obj.timestamp : Date.parse(obj.timestamp || '');
        if (!Number.isFinite(ts)) continue;
        const cwd = typeof obj.project === 'string' ? obj.project : '';
        if (isIgnoredTempPath(cwd, roots)) continue;
        const display = cleanSessionTitle(obj.display || '');
        const prev = byId.get(id);
        if (!prev) {
          byId.set(id, {
            id,
            agent: 'claude',
            agentLabel: AGENT_LABELS.claude,
            title: display,
            cwd,
            workspaceRoots: [],
            branch: '',
            sessionPath: historyPath,
            lastActivityMs: ts,
          });
        } else {
          if (!prev.title && display) prev.title = display;
          if (!prev.cwd && cwd) prev.cwd = cwd;
          if (ts > prev.lastActivityMs) prev.lastActivityMs = ts;
        }
      } catch { /* skip */ }
    }
  } catch {
    return [];
  }

  return [...byId.values()]
    .filter((s) => s.title && s.lastActivityMs >= cutoffMs && !isWorkPulseInternalPrompt(s.title))
    .map((s) => ({ ...s, lastActivityIso: new Date(s.lastActivityMs).toISOString() }));
}

export function scanAgentSessions(config, opts = {}) {
  const sources = Array.isArray(config?.agentSources) ? config.agentSources : [];
  if (!sources.length) return [];

  const homeDir = opts.homeDir || os.homedir();
  const nowMs = opts.nowMs || Date.now();
  const days = Number.isFinite(config.agentDays) ? config.agentDays : 14;
  const cutoffMs = nowMs - days * 24 * 60 * 60 * 1000;
  const roots = Array.isArray(config.roots) ? config.roots : [];
  const scopeAll = config.agentScopeAll === true;
  const knownPaths = opts.knownPaths || [];
  const knownBranches = opts.knownBranches || new Map();

  const all = [];
  if (sources.includes('codex')) {
    all.push(...scanCodexLikeAgent('codex', path.join(homeDir, '.codex'), cutoffMs, roots));
  }
  if (sources.includes('joycode')) {
    all.push(...scanCodexLikeAgent('joycode', path.join(homeDir, '.joycode'), cutoffMs, roots));
  }
  if (sources.includes('antigravity')) {
    all.push(...scanAntigravitySessions(homeDir, cutoffMs, roots, knownPaths, knownBranches));
  }
  if (sources.includes('claude')) {
    all.push(...scanClaudeSessions(homeDir, cutoffMs, roots));
  }

  const filtered = scopeAll ? all : all.filter((s) => matchesRoots(s, roots, knownPaths));
  filtered.sort((a, b) => (b.lastActivityMs || 0) - (a.lastActivityMs || 0));
  return filtered.slice(0, 120);
}
