import { defaults } from './config.mjs';
import { scanAgentSessions } from './agent-sessions.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

function git(dir, args) {
  try {
    return execFileSync('git', ['--no-optional-locks', '-C', dir, ...args], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function gitOk(dir, args) {
  try {
    execFileSync('git', ['--no-optional-locks', '-C', dir, ...args], {
      timeout: 3000,
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

function checkTargetMergeStatus(dir, targetRef) {
  if (!gitOk(dir, ['rev-parse', '--verify', targetRef])) {
    return { exists: false, state: 'unknown', unmergedCount: 0 };
  }
  if (gitOk(dir, ['merge-base', '--is-ancestor', 'HEAD', targetRef])) {
    return { exists: true, state: 'merged', unmergedCount: 0 };
  }
  const aheadStr = git(dir, ['rev-list', '--count', '--no-merges', `${targetRef}..HEAD`]);
  const ahead = Number.parseInt(aheadStr, 10) || 0;
  if (ahead === 0) {
    return { exists: true, state: 'merged', unmergedCount: 0 };
  }
  // Only run git cherry when commit distance is small (fast & catches cherry-picks without slowing down big histories)
  if (ahead <= 12) {
    const cherryOut = git(dir, ['cherry', targetRef, 'HEAD']);
    if (cherryOut) {
      const unmerged = cherryOut
        .split('\n')
        .filter((l) => l.startsWith('+ ')).length;
      if (unmerged === 0) {
        return { exists: true, state: 'merged', unmergedCount: 0 };
      }
      return { exists: true, state: 'not_merged', unmergedCount: unmerged };
    }
  }
  return { exists: true, state: 'not_merged', unmergedCount: ahead };
}

function inspectMergeStatus(dir, envRole, config) {
  if (envRole === 'test' || envRole === 'release') return null;
  return {
    test: checkTargetMergeStatus(dir, 'origin/'+config.test),
    release: checkTargetMergeStatus(dir, 'origin/'+config.release),
    master: checkTargetMergeStatus(dir, 'origin/'+config.main),
  };
}

function summarizeEnvMerge(worktrees, envKey) {
  const devWts = worktrees.filter((w) => w.mergeStatus && w.mergeStatus[envKey]?.exists);
  if (devWts.length === 0) {
    // Check if there is at least a local test/release merge branch in this task
    const hasLocalMergeBranch = worktrees.some((w) => w.envRole === envKey);
    return hasLocalMergeBranch
      ? { state: 'pending_mr', merged: 0, total: 1, unmergedCount: 0 }
      : { state: 'unknown', merged: 0, total: 0, unmergedCount: 0 };
  }

  let merged = 0;
  let unmergedCount = 0;
  for (const w of devWts) {
    if (w.mergeStatus[envKey].state === 'merged') {
      merged += 1;
    } else {
      unmergedCount += w.mergeStatus[envKey].unmergedCount || 0;
    }
  }

  if (merged === devWts.length) {
    return { state: 'merged', merged, total: devWts.length, unmergedCount: 0 };
  }
  if (merged > 0) {
    return { state: 'partial', merged, total: devWts.length, unmergedCount };
  }
  const hasLocalMergeBranch = worktrees.some((w) => w.envRole === envKey);
  if (hasLocalMergeBranch) {
    return { state: 'pending_mr', merged: 0, total: devWts.length, unmergedCount };
  }
  return { state: 'not_merged', merged: 0, total: devWts.length, unmergedCount };
}

export function fetchActiveRepos(rootDir, tasks) {
  const repoDirs = new Set();
  for (const t of tasks) {
    if (t.status === 'stale' || t.status === 'archived' || t.status === 'deleted') continue;
    for (const w of t.worktrees || []) {
      repoDirs.add(w.path);
    }
  }
  // Deduplicate by git common dir so we only fetch each physical repo once
  const fetchedCommon = new Set();
  const fetchedNames = [];
  for (const dir of repoDirs) {
    const common = git(dir, ['rev-parse', '--git-common-dir']);
    const resolved = common ? path.resolve(dir, common) : dir;
    if (fetchedCommon.has(resolved)) continue;
    fetchedCommon.add(resolved);
    try {
      execFileSync('git', ['-C', dir, 'fetch', 'origin', '--prune'], {
        timeout: 12000,
        stdio: 'ignore',
      });
      fetchedNames.push(path.basename(path.dirname(resolved)));
    } catch {
      // Ignore network/auth failure on individual repos
    }
  }
  return fetchedNames;
}

function parseRemoteWebUrl(rawUrl = '') {
  const u = rawUrl.trim();
  if (!u) return '';
  const ssh = u.match(/^(?:[a-zA-Z0-9._-]+@([^:/\s]+):|ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/)(.+)$/i);
  try {
    const url = new URL(ssh ? 'https://'+(ssh[1] || ssh[2])+'/'+ssh[3] : u);
    if (!['http:','https:'].includes(url.protocol)) return '';
    return url.origin+url.pathname.replace(/\/?$/,'').replace(/\.git$/i,'');
  } catch { return ''; }
}

function buildRepoLinks(webUrl, branch, envRole, config) {
  if (!webUrl) return null;
  const host = new URL(webUrl).hostname;
  const platform = config.platform!=='auto' ? config.platform :
    /(^|\.)gitlab\./i.test(host) ? 'gitlab' : /(^|\.)github\./i.test(host) ? 'github' : '';
  const webPath = new URL(webUrl).pathname.replace(/^\/+|\/+$/g,'');
  const fromTemplate = config.mrTemplate ? config.mrTemplate
    .replaceAll('{repo}', webUrl).replaceAll('{path}', webPath) : '';
  const mrCreateUrl = fromTemplate ||
    (platform==='gitlab' ? webUrl+'/-/merge_requests/new' : webUrl+'/compare');
  if (!platform) return {repoUrl:webUrl, mrCreateUrl};
  const lab = platform==='gitlab';
  const compare = name => !branch || branch==='DETACHED' || name===branch ? '' :
    webUrl+(lab?'/-/compare/':'/compare/')+encodeURIComponent(name)+'...'+encodeURIComponent(branch);
  return {
    repoUrl:webUrl, mrListUrl:webUrl+(lab?'/-/merge_requests':'/pulls'), mrCreateUrl,
    compareUrl:compare(['test','release'].includes(envRole) ? config[envRole] : config.main),
    test:compare(config.test), release:compare(config.release)
  };
}

function safeStatMtime(p) {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return 0;
  }
}

function safeReadText(p, maxLen = 4000) {
  try {
    const raw = fs.readFileSync(p, 'utf8');
    return raw.slice(0, maxLen);
  } catch {
    return '';
  }
}

/**
 * Extract normalized topic key from branch or folder name so multi-repo / test / release
 * worktrees for the same feature group together into one logical task.
 */
function extractTopicKey(repoName, branch, folderName, config) {
  const raw = (branch && branch !== 'HEAD' ? branch : folderName) || repoName;
  let s = raw
    .replace(/^(feature|feat|fix|merge|refactor|chore|hotfix|codex)[/_-]/i, '')
    .replace(/^.*$/, value=>config.prefix && value.startsWith(config.prefix) ? value.slice(config.prefix.length) : value)
    .replace(/[_-](test|release|master|main|clean|dev|pre|prod)(?=[_-]\d{4}$|$)/gi, '')
    .replace(/[_-]\d{4}$/, '')
    .replace(/[_-](test|release|master|main|clean)$/gi, '')
    .replace(/[_-]\d{4}$/, '')
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();

  if (!s || [config.main,config.test,config.release,'DETACHED'].includes(branch)) {
    s = `${repoName}_${s || 'main'}`.toLowerCase();
  }
  return s;
}

function detectEnvRole(branch, folderName, config) {
  if (branch===config.test) return 'test';
  if (branch===config.release) return 'release';
  if (branch===config.main) return 'main';
  const text = branch.toLowerCase();
  if (/release/.test(text)) return 'release';
  if (/[_-]test\b|merge_test|^test$/.test(text)) return 'test';
  if (/^merge[/_-]/.test(text)) return 'test';
  if (/^fix[/_-]/.test(text)) return 'fix';
  if (/^refactor[/_-]/.test(text)) return 'refactor';
  if (/^feature|^feat/.test(text)) return 'feature';
  return 'branch';
}

// Read local branch actions instead of inherited history from master/test.
// Only actions recorded on this branch count as local work. A detached
// HEAD reflog also contains work from unrelated checkouts, so don't use it.
export function branchActivity(dir, branch, repo, envRole, config=defaults) {
  const emails = new Set(config.emails.length ? config.emails : [git(dir,['config','user.email']).toLowerCase()].filter(Boolean));
  if (branch === 'DETACHED') return [];
  const format = '--format=%H%x1f%h%x1f%cI%x1f%an%x1f%s';
  const ref = 'refs/heads/' + branch;
  const log = git(dir, ['reflog','show','--no-merges',format+'%x1f%gs%x1f%ae',ref]);
  const byHash = new Map();
  function include(line, local) {
    const [hash,shortHash,date,author,subject,action,email] = line.split('\x1f');
    if (local && emails.size && !emails.has(email?.toLowerCase())) return;
    if (!subject || /^Merge (request #|remote-tracking branch |branch |pull request #)/i.test(subject)) return;
    if (local && !/^(commit( \((initial|amend)\))?|cherry-pick|revert):/.test(action)) return;
    if (!byHash.has(hash)) byHash.set(hash,{hash,shortHash,date,author,subject,repo,branch});
  }
  for (const line of log.split('\n')) include(line,true);
  // A new local branch inherits its starting point, not the work preceding it.
  // Do not mix rewritten first-parent hashes into the original activity journal.
  if (byHash.size || /branch: Created from (?!origin\/|refs\/remotes\/)/.test(log)) {
    return [...byHash.values()].sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
  }
  // Recover missing history after a clone. Exclude all known bases (including
  // an empty diff), follow only the first parent, and require the local author.
  const bases = config.main ? [config.main] : ['master','main'];
  if (['test','release'].includes(envRole)) bases.push(config[envRole]);
  const candidates = bases.flatMap(name => ['refs/remotes/origin/'+name,'refs/heads/'+name]);
  const refs = git(dir,['for-each-ref','--format=%(refname)',...candidates])
    .split('\n').filter(r=>candidates.includes(r));
  if (refs.length && ![...bases,config.test,config.release].includes(branch)) {
    if (emails.size) {
      const raw = git(dir,['log','--first-parent','--no-merges','-n','200',format+'%x1f%ae',ref,'--not',...refs,'--']);
      for (const line of raw.split('\n')) {
        if (emails.has(line.split('\x1f').at(-1).toLowerCase())) include(line,false);
      }
    }
  }
  return [...byHash.values()].sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
}

function detectMainBranch(dir, config) {
  if (config.main) return config.main;
  const originHead = git(dir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).replace(/^origin\//, '');
  if (originHead) return originHead;
  for (const candidate of ['main', 'master', 'trunk', 'develop']) {
    if (candidate === config.test || candidate === config.release) continue;
    if (gitOk(dir, ['rev-parse', '--verify', 'refs/remotes/origin/' + candidate]) ||
        gitOk(dir, ['rev-parse', '--verify', 'refs/heads/' + candidate])) {
      return candidate;
    }
  }
  const wtInfo = git(dir, ['worktree', 'list', '--porcelain']);
  const primarySection = wtInfo.split('\n\n')[0] || '';
  const primaryBranch = primarySection.match(/^branch refs\/heads\/(.+)$/m)?.[1]?.trim();
  if (primaryBranch && primaryBranch !== config.test && primaryBranch !== config.release &&
      !/^(feature|feat|fix|merge|refactor|chore|hotfix|codex)[/_-]/i.test(primaryBranch)) {
    return primaryBranch;
  }
  return 'main';
}

function inspectGitDir(dir, repoName, kind, config) {
  const main = detectMainBranch(dir, config);
  config = {...config,main};
  const branch = git(dir, ['branch', '--show-current']) || 'DETACHED';
  const statusOut = git(dir, ['status', '--porcelain']);
  const dirtyFiles = statusOut ? statusOut.split('\n').filter(Boolean) : [];

  let unpushed = 0;
  let hasUpstream = true;
  const aheadOut = git(dir, ['rev-list', '--count', '@{u}..HEAD']);
  if (aheadOut === '') {
    hasUpstream = false;
  } else {
    unpushed = Number.parseInt(aheadOut, 10) || 0;
  }

  const envRole = detectEnvRole(branch, path.basename(dir),config);
  const activity = branchActivity(dir,branch,repoName,envRole,config);
  const commits = activity.slice(0,8);
  const lastCommitMs = commits[0]?.date ? Date.parse(commits[0].date) : 0;
  const dirMtimeMs = Math.max(safeStatMtime(dir), safeStatMtime(path.join(dir, '.git')));
  const isFreshDevBranch = !lastCommitMs && !['main', 'test', 'release'].includes(envRole);
  const lastActivityMs = Math.max(lastCommitMs, dirtyFiles.length > 0 || isFreshDevBranch ? dirMtimeMs : 0);
  const remoteWebUrl = parseRemoteWebUrl(git(dir, ['remote', 'get-url', 'origin']));
  const hasRemote = Boolean(remoteWebUrl);
  const mergeStatus = hasRemote ? inspectMergeStatus(dir, envRole, config) : null;
  const links = buildRepoLinks(remoteWebUrl, branch, envRole, config);
  const canSubmitCode = Boolean(hasRemote && branch && branch !== 'DETACHED');

  return {
    path: dir,
    repoName,
    main,
    kind, // 'worktree' | 'repo'
    branch,
    envRole,
    dirtyCount: dirtyFiles.length,
    dirtyPreview: dirtyFiles.slice(0, 8),
    hasUpstream,
    unpushed,
    hasRemote,
    canSubmitCode,
    commits,
    exclusiveCommits: commits,
    localCommits: activity,
    mergeStatus,
    links,
    lastCommitDate: commits[0]?.date || null,
    lastCommitSubject: commits[0]?.subject || '',
    lastActivityMs,
  };
}

function scanRequirements(rootDir) {
  const reqRoot = path.join(rootDir, 'docs', 'requirements');
  if (!fs.existsSync(reqRoot)) return [];

  const items = [];
  const entries = fs.readdirSync(reqRoot, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const fullPath = path.join(reqRoot, entry.name);

    if (entry.isDirectory()) {
      const reviewPath = path.join(fullPath, 'REVIEW-STATUS.md');
      const taskStatusPath = path.join(fullPath, 'TASK-STATUS.md');
      const prdFiles = fs
        .readdirSync(fullPath)
        .filter((f) => /\.md$/i.test(f))
        .map((f) => path.join(fullPath, f));

      const reviewText = safeReadText(reviewPath);
      const taskText = safeReadText(taskStatusPath);
      const mtimeMs = Math.max(
        safeStatMtime(fullPath),
        ...prdFiles.map((f) => safeStatMtime(f))
      );

      let title = entry.name;
      let approvalStatus = null;
      let nextAction = '';

      if (reviewText) {
        const reqMatch = reviewText.match(/^requirement:\s*(.+)$/m);
        if (reqMatch) {
          title = reqMatch[1].replace(/（https?:\/\/[^）]+）/g, '').trim();
        }
        const reqApp = reviewText.match(/^requirementApproval:\s*(.+)$/m)?.[1]?.trim();
        const techApp = reviewText.match(/^technicalApproval:\s*(.+)$/m)?.[1]?.trim();
        const nextMatch = reviewText.match(/^nextAction:\s*(.+)$/m)?.[1]?.trim();
        if (nextMatch) nextAction = nextMatch;
        if (reqApp || techApp) {
          approvalStatus = [
            reqApp ? `需求: ${reqApp}` : '',
            techApp ? `技术评审: ${techApp}` : '',
          ]
            .filter(Boolean)
            .join(' | ');
        }
      }

      items.push({
        id: `req:${entry.name}`,
        slug: entry.name,
        title,
        path: fullPath,
        files: prdFiles,
        approvalStatus,
        nextAction,
        hasTaskStatus: Boolean(taskText),
        lastActivityMs: mtimeMs,
      });
    } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
      const content = safeReadText(fullPath, 2000);
      const h1 = content.match(/^#\s+(.+)$/m)?.[1]?.trim();
      const branchMatch = content.match(/`(feature\/[a-zA-Z0-9_-]+)`/);
      items.push({
        id: `req-doc:${entry.name}`,
        slug: entry.name.replace(/\.md$/i, ''),
        title: h1 || entry.name,
        path: fullPath,
        files: [fullPath],
        approvalStatus: null,
        nextAction: '',
        linkedBranch: branchMatch?.[1] || null,
        lastActivityMs: safeStatMtime(fullPath),
      });
    }
  }

  return items;
}

const SKIP_DIRS = new Set([
  'node_modules', 'dist', 'build', 'target', 'out', 'coverage', 'vendor', 'Pods',
  '__pycache__', 'venv', '.venv', '.next', '.nuxt', '.gradle', '.idea', '.vscode',
  '.cache', '.npm', '.pnpm-store', 'Library', 'Applications', 'maven-repo', '_photo',
  'androidSdk', 'ndk', 'cmake',
]);

const ALLOWED_HIDDEN_WORKTREE_DIRS = new Set([
  '.worktrees', '.git-worktrees', '.worktree',
]);

const NESTED_REPO_CONTAINERS = new Set([
  'worktrees', '.worktrees', '.git-worktrees', '.worktree', 'submodules',
]);

function findGitDirs(baseDir, maxDepth = 6) {
  const results = [];
  if (!fs.existsSync(baseDir)) return results;
  let visited = 0;
  const MAX_DIRS = 8000;

  function walk(dir, depth) {
    if (depth > maxDepth || visited >= MAX_DIRS) return;
    visited += 1;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const hasGit = entries.some((e) => e.name === '.git');
    if (hasGit) {
      results.push(dir);
      // If a non-root directory is already a git repo, only descend into explicit nested worktree/submodule containers.
      // If the selected workspace root itself has a .git folder (e.g. a meta workspace), keep walking its subdirectories.
      if (depth > 0) {
        for (const e of entries) {
          if (!e.isDirectory()) continue;
          if (NESTED_REPO_CONTAINERS.has(e.name)) {
            walk(path.join(dir, e.name), depth + 1);
          }
        }
        return;
      }
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (SKIP_DIRS.has(e.name)) continue;
      if (e.name.startsWith('.') && !ALLOWED_HIDDEN_WORKTREE_DIRS.has(e.name)) continue;
      walk(path.join(dir, e.name), depth + 1);
    }
  }

  walk(baseDir, 0);
  return results;
}

function cleanDocTitle(raw = '') {
  return raw
    .replace(/（https?:\/\/[^）]+）/g, '')
    .replace(/(技术开发与.*规范|技术设计文档|开发设计文档|前端开发设计文档|需求交互功能分析|PRD)$/g, '')
    .replace(/[_-]+$/g, '')
    .trim();
}

function cleanCommitToReqName(subject = '') {
  const s = subject.replace(/\s*关联需求\s*[\w/]+/g, '').trim();
  const match = s.match(/^(?:feat|fix|refactor|perf|chore)(?:\(([^)]+)\))?[:：]\s*(.+)$/i);
  if (match) {
    const scope = (match[1] || '').trim();
    const body = (match[2] || '').trim();
    if (scope && !body.startsWith(scope)) {
      const merged = `${scope} · ${body}`;
      return merged.length > 42 ? merged.slice(0, 42) + '…' : merged;
    }
    return body.length > 42 ? body.slice(0, 42) + '…' : body;
  }
  return s.length > 42 ? s.slice(0, 42) + '…' : s;
}

function extractChineseFromBranch(worktrees) {
  for (const w of worktrees) {
    const raw = (w.branch && w.branch !== 'DETACHED' ? w.branch : path.basename(w.path)) || '';
    if (/[\u4e00-\u9fa5]{2,}/.test(raw)) {
      const cleaned = raw
        .replace(/^(feature|feat|fix|merge|refactor)[/_-]/i, '')
        .replace(/[_-]\d{4}$/, '')
        .trim();
      if (cleaned) return cleaned;
    }
  }
  return '';
}

function isNoiseCommit(subject = '') {
  return (
    !subject ||
    /^Merge (branch|remote-tracking|request)/i.test(subject) ||
    /^chore\((版本|依赖)\)/i.test(subject) ||
    /^fix\(依赖\)/i.test(subject) ||
    /^chore\(.*\): 移除.*单测/.test(subject) ||
    /^(feat|fix)[:：]\s*(反合代码|bug|优化|修改提示语|权限修改|Initial commit)/i.test(subject) ||
    /^Initial commit$/i.test(subject)
  );
}

function pickReadableTitle(topicKey, worktrees, reqItem, agentSessions = []) {
  // 1. Requirement doc title (highest priority)
  if (reqItem?.title) {
    const cleaned = cleanDocTitle(reqItem.title);
    if (cleaned) return cleaned;
  }

  // 2. Latest linked Agent conversation title/content
  const latestSessionTitle = agentSessions?.[0]?.title?.trim();
  if (latestSessionTitle) return latestSessionTitle;

  // 3. Chinese requirement name embedded in branch name
  const cnBranch = extractChineseFromBranch(worktrees);
  if (cnBranch) return cnBranch;

  // 3. Branch-exclusive commits (only commits unique to this branch, never inherited master commits)
  const primaryWts = worktrees.filter((w) => w.envRole !== 'test' && w.envRole !== 'release');
  const sourceWts = primaryWts.length > 0 ? primaryWts : worktrees;
  const isFixOnly = sourceWts.every((w) => w.envRole === 'fix');

  const exclusivePool = sourceWts
    .flatMap((w) => (w.exclusiveCommits?.length ? w.exclusiveCommits : w.commits.slice(0, 1)))
    .filter((c) => !isNoiseCommit(c.subject));

  if (!isFixOnly) {
    // Prefer feat(...) commits; among them pick the earliest foundational feat commit on this branch
    const featCommits = exclusivePool
      .filter((c) => /^feat(\([^)]+\))?[:：]/i.test(c.subject))
      .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));

    if (featCommits.length > 0) {
      return cleanCommitToReqName(featCommits[0].subject);
    }
  }

  // Otherwise pick the most recent meaningful branch-exclusive commit
  const sortedDesc = [...exclusivePool].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  if (sortedDesc.length > 0) {
    return cleanCommitToReqName(sortedDesc[0].subject);
  }

  // 4. Fallback to readable topicKey
  return topicKey.replace(/_/g, ' ');
}

function inferAutoStatus(task, nowMs) {
  const daysSince = task.lastActivityMs
    ? (nowMs - task.lastActivityMs) / (1000 * 60 * 60 * 24)
    : 999;

  if (task.requirement?.approvalStatus && /PENDING/i.test(task.requirement.approvalStatus)) {
    return 'waiting';
  }
  if (daysSince <= 5) {
    return 'in_progress';
  }
  if (daysSince <= 14) {
    return 'waiting';
  }
  return 'stale';
}

function inferCategory(task) {
  if (task.source === 'agent') return 'agent';
  if (task.requirement) return 'requirement';
  const branches = task.worktrees.map((w) => w.branch.toLowerCase());
  if (branches.some((b) => b.startsWith('fix/') || b.startsWith('fix_'))) return 'bugfix';
  if (branches.some((b) => b.startsWith('feature') || b.startsWith('feat'))) return 'feature';
  if (branches.some((b) => b.startsWith('refactor'))) return 'refactor';
  return 'other';
}

export function discover(config) {
  const depth = Number.isFinite(config.scanDepth) ? config.scanDepth : defaults.scanDepth;
  const paths = new Set(config.roots.flatMap(root=>findGitDirs(root, depth)));
  const repos = new Set();
  const items = [];
  const identities = new Set();
  for (const dir of paths) {
    const common = git(dir,['rev-parse','--git-common-dir']);
    if (!common) continue;
    const base = fs.realpathSync(path.resolve(dir,common));
    if (!repos.has(base)) {
      repos.add(base);
      const email = git(dir,['config','user.email']);
      if (email) identities.add(email);
      if (config.linked) {
        for (const field of git(dir,['worktree','list','--porcelain','-z']).split('\0')) {
          if (!field.startsWith('worktree ')) continue;
          const wt = field.slice(9);
          if (fs.existsSync(path.join(wt,'.git'))) paths.add(fs.realpathSync(wt));
        }
      }
    }
    const kind = fs.statSync(path.join(dir,'.git')).isFile() ? 'worktree' : 'repo';
    const repoName = path.basename(base)==='.git' ? path.basename(path.dirname(base)) : path.basename(dir);
    items.push({dir,repoName,kind});
  }
  return {items, repoCount:repos.size, identities:[...identities]};
}

function safeRealpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return p ? path.resolve(p) : '';
  }
}

function isSameOrChildPath(child, parent) {
  if (!child || !parent) return false;
  const c = safeRealpath(child);
  const p = safeRealpath(parent);
  return c === p || c.startsWith(p + path.sep);
}

function findEnclosingGitDir(dir) {
  if (!dir || !fs.existsSync(dir)) return '';
  const top = git(dir, ['rev-parse', '--show-toplevel']);
  return top ? safeRealpath(top) : '';
}

export function scanWorkspace(config, opts = {}) {
  const nowMs = opts.nowMs || Date.now();
  const rootDir = config.roots.join(' · ');
  const requirements = config.roots.flatMap(scanRequirements);
  const groups = new Map();
  const discovered = discover(config);
  const knownPaths = discovered.items.map((i) => i.dir);
  const inspectedByPath = new Map();

  for (const {dir,repoName,kind} of discovered.items) {
    const item = inspectGitDir(dir,repoName,kind,config);
    inspectedByPath.set(safeRealpath(dir), item);
    if (!item.dirtyCount && !item.localCommits.length && ['main','test','release'].includes(item.envRole)) continue;
    const key = extractTopicKey(repoName, item.branch, path.basename(dir), {...config,main:item.main});
    const taskId = `git:${key}`;
    if (!groups.has(taskId)) {
      groups.set(taskId, {
        id: taskId,
        topicKey: key,
        source: 'git',
        worktrees: [],
        agentSessions: [],
        requirement: null,
        lastActivityMs: 0,
      });
    }
    const g = groups.get(taskId);
    g.worktrees.push(item);
    if (item.lastActivityMs > g.lastActivityMs) {
      g.lastActivityMs = item.lastActivityMs;
    }
  }

  // Attach requirements to matching git groups, or create standalone requirement tasks
  for (const req of requirements) {
    let matchedGroup = null;
    if (req.linkedBranch) {
      for (const g of groups.values()) {
        if (g.worktrees.some((w) => w.branch === req.linkedBranch)) {
          matchedGroup = g;
          break;
        }
      }
    }
    if (!matchedGroup) {
      const slugNorm = req.slug.toLowerCase().replace(/[^a-z0-9]+/g, '_');
      for (const g of groups.values()) {
        if (slugNorm===g.topicKey) {
          matchedGroup = g;
          break;
        }
      }
    }

    if (matchedGroup) {
      matchedGroup.requirement = req;
      matchedGroup.lastActivityMs = Math.max(matchedGroup.lastActivityMs, req.lastActivityMs);
    } else {
      groups.set(req.id, {
        id: req.id,
        topicKey: req.slug,
        source: 'requirement',
        worktrees: [],
        agentSessions: [],
        requirement: req,
        lastActivityMs: req.lastActivityMs,
      });
    }
  }

  // Scan selected AI agent conversations and attach to matching git tasks or create standalone agent cards
  const rootReals = new Set(config.roots.map((r) => safeRealpath(r)));
  const genericBranches = new Set(['DETACHED', 'HEAD', 'main', 'master', 'test', 'release', 'develop', 'dev', 'trunk', config.test, config.release]);
  const knownBranches = new Map();
  for (const g of groups.values()) {
    if (g.source !== 'git') continue;
    for (const w of g.worktrees) {
      if (w.branch && w.branch.length >= 6 && !genericBranches.has(w.branch) && w.branch !== w.main) {
        knownBranches.set(w.branch, w.path);
      }
    }
  }
  const agentSessions = scanAgentSessions(config, { ...opts, nowMs, knownPaths, knownBranches });
  for (const session of agentSessions) {
    const mutatedPaths = Array.isArray(session.mutatedPaths) ? session.mutatedPaths : [];
    const hasCodeMutation = session.hasCodeMutation === true && mutatedPaths.length > 0;

    // Resolve touched worktrees (most recent first), keeping AT MOST ONE latest dev branch per repoName!
    const byRepo = new Map();
    if (hasCodeMutation) {
      for (const p of mutatedPaths) {
        const realP = safeRealpath(p);
        let inspected = inspectedByPath.get(realP);
        if (!inspected) {
          const gitTop = findEnclosingGitDir(p);
          if (gitTop) {
            inspected = inspectedByPath.get(gitTop);
            if (!inspected) {
              const common = git(gitTop, ['rev-parse', '--git-common-dir']);
              const base = common ? safeRealpath(path.resolve(gitTop, common)) : gitTop;
              const kind = fs.existsSync(path.join(gitTop, '.git')) && fs.statSync(path.join(gitTop, '.git')).isFile() ? 'worktree' : 'repo';
              const repoName = path.basename(base) === '.git' ? path.basename(path.dirname(base)) : path.basename(gitTop);
              inspected = inspectGitDir(gitTop, repoName, kind, config);
              inspectedByPath.set(gitTop, inspected);
            }
          }
        }
        if (!inspected || !inspected.hasRemote) continue;
        if (rootReals.has(safeRealpath(inspected.path)) && genericBranches.has(inspected.branch)) continue;
        if (genericBranches.has(inspected.branch) && !inspected.dirtyCount && !inspected.localCommits.length) continue;

        const existing = byRepo.get(inspected.repoName);
        if (!existing) {
          // Since mutatedPaths is already sorted newest-first, the first dev branch seen for a repo is the latest!
          byRepo.set(inspected.repoName, inspected);
        } else {
          // Only replace if the first seen was a temporary test/release merge branch and we now see the actual dev branch
          const existingIsMergeEnv = ['test', 'release', 'main'].includes(existing.envRole);
          const currentIsDev = !['test', 'release', 'main'].includes(inspected.envRole);
          if (existingIsMergeEnv && currentIsDev) {
            byRepo.set(inspected.repoName, inspected);
          }
        }
      }
    }

    const worktrees = [...byRepo.values()];
    let matchedGroup = null;

    // Only merge into an existing single-repo Git task when this conversation genuinely mutated that single repo/worktree
    if (worktrees.length === 1) {
      const targetWt = worktrees[0];
      for (const g of groups.values()) {
        if (g.source !== 'git') continue;
        if (g.worktrees.some((w) => safeRealpath(w.path) === safeRealpath(targetWt.path))) {
          matchedGroup = g;
          break;
        }
      }
    }

    if (matchedGroup) {
      matchedGroup.agentSessions.push({
        id: session.id,
        agent: session.agent,
        agentLabel: session.agentLabel,
        title: session.title,
        cwd: session.cwd,
        branch: worktrees[0]?.branch || session.branch,
        sessionPath: session.sessionPath,
        lastActivityMs: session.lastActivityMs,
        lastActivityIso: session.lastActivityIso,
      });
      if (session.lastActivityMs > matchedGroup.lastActivityMs) {
        matchedGroup.lastActivityMs = session.lastActivityMs;
      }
    } else {
      const taskId = `agent:${session.agent}:${session.id}`;
      groups.set(taskId, {
        id: taskId,
        topicKey: session.id,
        source: 'agent',
        agent: session.agent,
        agentLabel: session.agentLabel,
        // Pure conversation without code changes should not expose an unrelated repo directory
        agentCwd: worktrees.length ? (worktrees[0].path || session.cwd || '') : '',
        agentSessions: [{
          id: session.id,
          agent: session.agent,
          agentLabel: session.agentLabel,
          title: session.title,
          cwd: worktrees.length ? (worktrees[0].path || session.cwd || '') : '',
          branch: worktrees[0]?.branch || '',
          sessionPath: session.sessionPath,
          lastActivityMs: session.lastActivityMs,
          lastActivityIso: session.lastActivityIso,
        }],
        worktrees,
        requirement: null,
        lastActivityMs: session.lastActivityMs,
      });
    }
  }

  // Collect all recent commits for Daily Recap
  const commitMap = new Map();
  const localByHash = new Map();
  const tasks = [];

  for (const g of groups.values()) {
    const repos = [...new Set(g.worktrees.map((w) => w.repoName))];
    const totalDirty = g.worktrees.reduce((sum, w) => sum + w.dirtyCount, 0);
    const totalUnpushed = g.worktrees.reduce((sum, w) => sum + w.unpushed, 0);
    const autoTitle = g.source === 'agent'
      ? (g.agentSessions?.[0]?.title || g.topicKey)
      : pickReadableTitle(g.topicKey, g.worktrees, g.requirement, g.agentSessions);
    const autoStatus = inferAutoStatus(g, nowMs);
    const autoCategory = inferCategory(g);
    const canSubmitCode = g.worktrees.some((w) => Boolean(w.canSubmitCode));

    const taskCommits = [];
    const seenHash = new Set();
    for (const w of g.worktrees) {
      for (const c of w.localCommits) {
        if (!localByHash.has(c.hash)) localByHash.set(c.hash, { ...c, taskId: g.id });
      }
      for (const c of w.commits) {
        if (!seenHash.has(c.hash)) {
          seenHash.add(c.hash);
          taskCommits.push(c);
        }
        if (!commitMap.has(c.hash)) {
          commitMap.set(c.hash, { ...c, taskId: g.id, taskTitle: autoTitle });
        }
      }
    }
    taskCommits.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));

    const mergeSummary = canSubmitCode && g.worktrees.length
      ? {
          test: summarizeEnvMerge(g.worktrees, 'test'),
          release: summarizeEnvMerge(g.worktrees, 'release'),
          master: summarizeEnvMerge(g.worktrees, 'master'),
        }
      : null;

    const repoLinks = {};
    for (const w of g.worktrees) {
      if (w.links?.repoUrl && !repoLinks[w.repoName]) {
        repoLinks[w.repoName] = w.links;
      }
    }

    tasks.push({
      id: g.id,
      topicKey: g.topicKey,
      source: g.source,
      agent: g.agent || null,
      agentLabel: g.agentLabel || '',
      agentCwd: g.agentCwd || '',
      agentSessions: g.agentSessions || [],
      canSubmitCode,
      autoTitle,
      autoStatus,
      autoCategory,
      repos,
      repoLinks,
      totalDirty,
      totalUnpushed,
      mergeSummary,
      lastActivityMs: g.lastActivityMs,
      lastActivityIso: g.lastActivityMs ? new Date(g.lastActivityMs).toISOString() : null,
      requirement: g.requirement,
      worktrees: g.worktrees.map((w) => ({
        path: w.path,
        repoName: w.repoName,
        kind: w.kind,
        main: w.main,
        branch: w.branch,
        envRole: w.envRole,
        dirtyCount: w.dirtyCount,
        dirtyPreview: w.dirtyPreview,
        hasUpstream: w.hasUpstream,
        unpushed: w.unpushed,
        hasRemote: w.hasRemote,
        canSubmitCode: w.canSubmitCode,
        mergeStatus: w.mergeStatus,
        links: w.links,
        lastCommitDate: w.lastCommitDate,
        lastCommitSubject: w.lastCommitSubject,
      })),
      recentCommits: taskCommits.slice(0, 10),
    });
  }

  tasks.sort((a, b) => (b.lastActivityMs || 0) - (a.lastActivityMs || 0));

  const allRecentCommits = [...commitMap.values()]
    .filter((c) => !/^Merge (request|remote-tracking|branch)/i.test(c.subject))
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
    .slice(0, 80);

  return {
    scannedAt: new Date(nowMs).toISOString(),
    rootDir,
    tasks,
    allRecentCommits,
    localCommits: [...localByHash.values()],
  };
}
