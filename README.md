# WorkPulse（通用版）

零依赖、纯本地的多仓库开发任务看板与日/周/月进展工作台。自动从本机 Git 仓库与 Worktree 识别在研任务、分支合并状态与提交记录，支持随手记进度和一键生成工作复盘。

## 环境要求

- Node.js `>= 20`
- Git（已加入 `PATH`）

## 一键启动（支持 `npx`）

### 方式一 · 首次通过 GitHub 启动

```bash
npx --yes github:gougm-446/workpulse
```

首次运行会把程序安装到当前用户的 `~/.workpulse/runtime/`，随后打开工作台。关闭服务后，下次直接运行以下命令，无需访问 GitHub，也不依赖 npm 缓存。

```bash
workpulse
```

命令优先放在 PATH 中已有的用户级目录。若终端提示目录不在 PATH，请按提示将该目录加入用户 PATH 后重开终端。不会改写 shell 启动文件、覆盖其他同名程序或要求 sudo。再次用 npx 启动新版本即可更新。仅临时运行可追加 `--no-install`。

### 方式二 · 使用本地安装包

将安装包放在当前目录，保留 `file:` 前缀。

```bash
npx --offline --yes file:./workpulse-1.3.0.tgz
```

### 方式三：克隆项目目录启动

```bash
git clone https://github.com/gougm-446/workpulse.git
cd workpulse
npm start
```

## 首次使用引导

首次启动后会自动在浏览器打开 `http://127.0.0.1:4399/setup.html` 完成两步初始化：

1. **连接代码目录**：点击 **「打开文件夹选择」** 直接通过系统目录框点选一个或多个项目目录（macOS 支持按住 ⌘ 多选，也支持手动粘贴路径），自动向下扫描 4 层内的 Git 仓库与提交身份。
2. **确认扫描规则**：确认主干（支持自动识别 `main` / `master` / `trunk` 等）、测试分支、发布分支名称，可选配置个人分支前缀（如 `alex_`）与 GitHub / GitLab / Coding 兼容的合并请求链接；启用 AI 总结时支持自由选择 Agent（默认 **JoyCode**，同时支持 **Codex** / **Claude Code** / **Cursor Agent**）。

随时可在左侧导航点击 **「工作区设置」**（或启动时附加 `--setup`）调整配置。

### Agent 检测

工作区设置默认选择 JoyCode，AI 总结默认关闭。检测会查找 PATH、用户级安装目录、npm、nvm、pnpm 和常见 CLI 目录。仅找到文件无法证明已登录或支持生成报告。JoyCode 需要可执行 `exec` 的 CLI，桌面应用和编辑器启动器无法替代它。

若缺少命令，可以在终端执行 `command -v joycode`（Windows 用 `where.exe joycode`），在对应 Agent 下填写可信的完整文件路径，点击「重新检测」后保存。每个 Agent 单独保存，清空路径恢复自动检测。Windows 支持 .exe 及标准 npm 的 Node.js .cmd 启动脚本。

## 命令行参数

```text
workpulse [--port 4399] [--data-dir ~/.workpulse] [--setup] [--no-open] [--install | --no-install]
```

- `--install` 显式安装本地命令，`--no-install` 跳过安装。查询版本和帮助不会安装。
- `--port <port>`：指定监听端口（默认 `4399`，仅绑定 `127.0.0.1` 本机回环地址）
- `--data-dir <dir>`：指定本地数据保存目录（默认 `~/.workpulse`，也可通过环境变量 `WORKPULSE_DATA_DIR` 设置）
- `--setup`：启动后直接打开工作区设置页
- `--no-open`：仅启动服务，不自动打开浏览器

## 隐私与安全设计

- **零侵入**：所有 Git 读取均启用 `--no-optional-locks`，绝不修改你的代码、分支或 Git 配置；首次扫描不主动执行 `git fetch`（仅在手动点击「同步远端」时拉取远端分支状态）。
- **本地优先**：任务状态、手记和报表默认保存在本机 `~/.workpulse/`（目录权限 `0700`，文件权限 `0600`），不依赖任何外部账号。
- **凭据脱敏**：解析仓库远程地址时自动剥离 URL 中可能包含的用户名与 Token；仅允许本机同源页面访问 API。
- **AI 可插拔**：AI 总结默认关闭，无需 AI 即可完整使用看板与本地日/周/月报；开启后可选择本机已登录的 CLI Agent（默认 JoyCode，支持 Codex / Claude Code / Cursor Agent），只读处理脱敏后的摘要文本。
