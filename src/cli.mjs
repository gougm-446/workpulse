#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { setDataDir } from './store.mjs';
import { start } from './server.mjs';

const args = process.argv.slice(2);
let port = 4399;
let openBrowser = true;
let openSetup = false;

while (args.length) {
  const arg = args.shift();
  if (arg === '--help' || arg === '-h') {
    console.log('用法: workpulse [--port 4399] [--data-dir ~/.workpulse] [--setup] [--no-open]\n本地启动开发工作台，按 Ctrl+C 停止。');
    process.exit(0);
  } else if (arg === '--version' || arg === '-v') {
    console.log('1.2.0');
    process.exit(0);
  } else if (arg === '--no-open') {
    openBrowser = false;
  } else if (arg === '--setup') {
    openSetup = true;
  } else if (arg === '--port') {
    port = Number(args.shift());
  } else if (arg === '--data-dir') {
    setDataDir(args.shift());
  } else {
    console.error('不支持的参数，请用 --help 查看用法');
    process.exit(1);
  }
}

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('请选择 1 至 65535 的整数端口');
  process.exit(1);
}

try {
  execFileSync('git', ['--version'], { stdio: 'ignore', timeout: 5000 });
} catch {
  console.error('未找到 Git，请安装 Git 并加入 PATH 后重试。');
  process.exit(1);
}

start(port, openBrowser, openSetup);
