# WorkPulse（通用版）

本地运行的多仓库开发任务看板与日/周/月进展工作台。自动从本机 Git 仓库与 Worktree 识别在研任务、分支合并状态与提交记录，支持随手记进度和一键生成工作复盘。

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
npx --yes file:./workpulse-1.4.0.tgz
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

### 在看板接入 JoyCode

1. 在工作区设置中开启「AI 总结」，默认选中 JoyCode。也可以从报表的「接入 AI 总结」进入。
2. 点击「一键接入 JoyCode」。已有命令的同事可直接点「测试连接」。WorkPulse 用虚构需求检查真实模型返回，不读取你的仓库内容做测试。测试和生成可能消耗模型额度。
3. 如果本机登录可用，就能直接看到「模型可用」。若出现「需登录」，点击「登录 JoyCode」，完成官方登录后再测一次。WorkPulse 不接收账号密码，也不导出桌面凭据。
4. 保存后打开日、周、月报，点击「AI 总结」。结果会缓存在本机。点击「重新生成」可跳过已保存的结果。

一键接入要求企业网络、npm 和 Node.js 22.22.0 以上。支持 macOS 与 Linux 的 arm64、x64 和 Windows x64。点击接入才会下载企业 npm 的 `@joycode/joycode-cli` 1.0.19 和当前平台组件，校验包完整性后安装在 `~/.workpulse/tools/joycode/`。不会覆盖已有全局命令或修改 shell 配置。使用现有 CLI 的优先级为手动路径、WorkPulse 专用安装、自动发现的命令。

检测到桌面应用并不保证账号有权限使用官方模型。测试失败可检查企业网络、账号权限和额度。已安装过旧会话助手的同事，请清空手动路径后重新检测，无需保留助手。自定义 CLI 请仅选择可信的可执行文件。

AI 默认关闭。生成时由所选客户端在线处理经过筛选的标题、提交摘要、手记和待办，敏感字段过滤无法识别所有业务机密。请只在获准处理的数据范围内使用。关闭后仍可使用本地报告。也可以选择 Codex、Antigravity、Claude Code 或 Cursor Agent。Codex 检测 `codex`，Antigravity 检测 `agy`，需要已安装并登录对应 CLI。Antigravity 和 Cursor 通过命令行参数接收摘要素材，可能出现在本机进程信息中。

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
