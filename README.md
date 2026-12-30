# 拾光集 · 私人收藏与资料库

一个可自托管的私人收藏夹，用来保存文档、图片、视频、MP3 / 音频和网页链接，并按类型、标签与关键词整理。

- **后端**：单进程 Python 3 服务，仅使用标准库；SQLite 持久化。
- **前端**：原生 HTML / CSS / JavaScript，无构建步骤、无第三方运行时依赖、无外部 CDN。
- **隐私模型**：每个账号只看得见自己的收藏；管理员可以管理所有账号的角色、状态与权限并查看权限记录，**看不到其他成员的私人收藏内容**。
- **多端访问**：响应式界面适配电脑、平板与手机；支持安装为 PWA，手机浏览器也可直接使用。

![拾光集登录页](docs/screenshots/01-login.png)

## 功能特性

### 收藏与管理

- 批量上传任意文件；单个文件默认上限 2048 MB，可在服务端调整。
- 视频与音频自动识别、分类和在线播放，支持 HTTP Range 分段请求，可拖动进度条。
- 保存网站链接：标题、网址、备注与标签；卡片展示域名，详情可访问或复制链接。
- 网格 / 列表两种视图，按类型筛选，按最近添加 / 最早添加 / 标题排序。
- 关键词搜索覆盖标题、备注、标签、文件名、网址与域名。
- 编辑元数据，删除前二次确认；上传过程显示进度，失败可重试。

### 账号、权限与审计

- 登录页可自助注册；管理员也可以在权限管理中创建账号。
- 密码使用 PBKDF2-HMAC-SHA256（310,000 次迭代）加盐哈希保存。
- 会话 Cookie 为 `HttpOnly` + `SameSite=Lax`，默认 12 小时；勾选“保持登录”可延长到 30 天。
- 角色：普通用户、管理员。管理员默认拥有全部权限。
- 每个普通账号拥有 5 项可独立开关的权限：

  | 权限 | 说明 |
  | --- | --- |
  | 上传文件 | 上传文档、图片及其他普通文件 |
  | 上传视频 / 音频 | 上传视频和音频文件并在线播放 |
  | 保存网站链接 | 收藏网页链接并添加备注 |
  | 下载原文件 | 将已保存的文件下载到本地 |
  | 删除个人收藏 | 删除自己资料库中的条目 |

- 管理员可以调整其他账号的角色、启用 / 停用状态与权限，不能修改自己的角色、状态或权限；系统始终保留至少一个启用的管理员。
- 停用账号、重置密码会让该账号的全部旧会话立即失效。
- 权限记录（审计日志）：注册、创建账号、登录、登录失败、角色变更、状态变更、权限变更、重置密码、修改密码、资料更新；管理员可按账号、操作类型筛选。
- 所有者修改自己的显示名称和密码在「个人设置」中完成。

### 界面与体验

- 独立设计的登录页、收藏卡片、详情预览、权限管理面板与移动端底部导航。
- 视频 / 音频预览、图片预览、链接卡片、普通文件卡片。
- 支持键盘操作、模态框焦点管理、屏幕阅读器标签与 `prefers-reduced-motion`。
- 可“添加到主屏幕”（Web App Manifest 与 PNG 图标）。

## 界面预览

| 我的资料库（桌面） | 权限管理 |
| --- | --- |
| ![资料库桌面端](docs/screenshots/02-library.png) | ![权限管理](docs/screenshots/03-admin-users.png) |

| 资料库（手机） | 编辑成员权限 |
| --- | --- |
| ![手机端资料库](docs/screenshots/04-mobile-library.png) | ![编辑权限](docs/screenshots/05-edit-permissions.png) |

![视频在线播放](docs/screenshots/06-video-preview.png)

> 截图中的账号、收藏与密码均为测试数据。

## 技术栈

- Python 3.10+（标准库：`http.server`、`sqlite3`、`hashlib`、`secrets` 等）
- SQLite（WAL 模式）
- 原生 HTML5 / CSS3 / JavaScript（ES2020+，无框架）
- 可选：Node.js 22+ 与 Chrome / Edge，仅用于运行浏览器端到端检查
- 可选：Pillow，仅用于重新生成应用图标（`scripts/make_icons.py`）

## 快速开始

### 1. 准备环境

需要 Python 3.10 或更高版本。服务端和前端运行都不需要安装第三方包。

```powershell
# 检查 Python
python --version
```

### 2. 启动服务

```powershell
# 在项目根目录执行（Windows）
python server.py
```

```bash
# Linux / macOS
python3 server.py
```

打开 <http://127.0.0.1:8787/>。

首次启动会自动：

- 创建 `data/collection.db` 与 `data/uploads/`；
- 创建内置管理员账号 `admin`，随机生成强密码，并写入项目根目录的 `ADMIN_CREDENTIALS.txt`；
- 在权限记录中写入“系统初始化”事件。

请打开 `ADMIN_CREDENTIALS.txt` 查看初始密码并登录。该文件不会进入 Git，**请勿将它上传到仓库或发给他人**。首次登录后建议在「个人设置」中修改管理员密码。

### 3. 创建其他账号

- 成员可在登录页点击「创建账号」自助注册（默认开放；设置 `COLLECTION_ALLOW_REGISTRATION=0` 后登录页会隐藏注册入口）；或
- 管理员登录后在「权限管理 → 新建账号」中创建，并设置初始权限。

### 4. 手机 / 局域网访问

服务默认监听 `0.0.0.0:8787`。手机与电脑连接同一个 Wi-Fi 后，在手机浏览器访问：

```text
http://<电脑的局域网 IP>:8787/
```

- 需要让 Windows 防火墙放行 TCP `8787` 的入站连接，且来源仅限本地子网。Windows 上可使用下面的脚本（会请求管理员权限 / UAC 确认）：

  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\allow-firewall.ps1 -Port 8787
  ```

- 查看当前运行状态、局域网地址、防火墙与自启状态：

  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\show-info.ps1
  ```

- 如果没有 `scripts/` 或在 Linux / macOS 上运行，请用系统防火墙工具放行对应端口，并保持电脑与手机在同一网络。
- 如果打不开：确认电脑和手机在同一子网、路由器未开启 AP 隔离 / 客户端隔离、电脑 IP 未变化，并在系统设置中确认网络类型与防火墙规则。
- **本项目默认只面向可信局域网，使用 HTTP。不要把端口直接映射到公网。** 如需跨互联网访问，请使用 HTTPS 反向代理或 Tailscale / ZeroTier 等私有组网，并在网络层限制访问。

### 5. Windows 后台运行与开机自启（可选）

`scripts/` 中的 PowerShell 脚本仅面向 Windows，文件保存为 UTF-8 with BOM，兼容 Windows PowerShell 5.1。

| 脚本 | 作用 |
| --- | --- |
| `scripts/start-server.ps1` | 后台隐藏启动服务，并等待健康检查通过；已运行时会直接退出 0 |
| `scripts/stop-server.ps1` | 停止监听指定端口上的拾光集服务进程 |
| `scripts/install.ps1` | 启动服务、收紧凭据文件权限、添加防火墙规则（UAC）、创建桌面与启动文件夹快捷方式 |
| `scripts/allow-firewall.ps1` | 添加或刷新防火墙规则：允许 TCP 端口入站，仅本地子网，`Private / Public` 配置 |
| `scripts/show-info.ps1` | 输出服务状态、访问地址、防火墙与自启状态 |

```powershell
# 一键安装（幂等，可重复运行）
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1

# 停止 / 启动
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\stop-server.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-server.ps1

# 查看状态与地址
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\show-info.ps1
```

`install.ps1` 会在桌面创建 `拾光集` 快捷方式，并在启动文件夹创建 `拾光集资料库` 快捷方式。若防火墙规则未能自动添加，桌面会留下 `允许手机访问（需管理员）` 快捷方式，双击并在 UAC 窗口中点击“是”即可。脚本可用 `COLLECTION_PYTHON` 环境变量指定 `python.exe` 路径。

在 Linux / macOS 上，可用 systemd、launchd、supervisor 或进程管理器运行 `python3 server.py`。

### 6. 云端公网部署（Render / Docker）

GitHub 仓库与 GitHub Pages 只存代码 / 托管静态页面，**不能运行本项目的 Python 后端**。要得到一个公网可登录的地址，需要把仓库部署到支持 Python 与持久化存储的平台。

- **Render（推荐）**：仓库根目录已包含 `render.yaml` 和 `Dockerfile`。在 Render 选择 **New → Blueprint** 并连接本仓库，按提示填写 `COLLECTION_ADMIN_PASSWORD`，即可创建带 5 GB 持久化磁盘的 Web Service。部署后访问 Render 提供的 `https://<service>.onrender.com/` 即可看到登录页。
- **Docker / 自有服务器**：复制 `.env.example` 为 `.env`，修改 `COLLECTION_ADMIN_PASSWORD`，执行 `docker compose up -d --build`。生产环境建议放在 Caddy / Nginx 的 HTTPS 反向代理之后。
- 主要云部署文件：`Dockerfile`、`docker-compose.yml`、`.env.example`、`render.yaml`、`.python-version`、`DEPLOYMENT.md`。
- 云端运行要点：
  - Render 自动注入 `PORT`，应用会自动使用，不要额外设置 `COLLECTION_PORT`。
  - 数据目录必须是持久化磁盘（Render 挂载 `/var/data`，Docker 使用命名卷 `/data`），否则重启会丢数据。
  - `render.yaml` 默认 `COLLECTION_ALLOW_REGISTRATION=0`，关闭公网自助注册，成员由管理员创建；需要开放时在平台改为 `1`。
  - Render / HTTPS 模式下自动启用 `Secure` Cookie，并通过 `X-Forwarded-For` 记录真实来源 IP（仅信任代理时）。
  - 使用自定义域名时，在平台设置 `COLLECTION_PUBLIC_URL=https://你的域名`。

完整的 Render Blueprint、Docker Compose、HTTPS 反向代理、持久化磁盘、备份、更新和排查步骤见 [DEPLOYMENT.md](DEPLOYMENT.md)。

## 配置项

在启动服务前设置环境变量：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `COLLECTION_HOST` | `0.0.0.0` | 监听地址；设为 `127.0.0.1` 后仅本机可访问 |
| `COLLECTION_PORT` | `8787` | 服务端口；未设置时读取平台注入的 `PORT`（如 Render） |
| `COLLECTION_DATA_DIR` | `<项目目录>/data` | 数据库、上传文件、日志的目录 |
| `COLLECTION_CREDENTIALS_FILE` | `<项目目录>/ADMIN_CREDENTIALS.txt` | 初始管理员凭据的写入路径（仅首次初始化时写入） |
| `COLLECTION_PUBLIC_URL` | 自动检测局域网地址；Render 自动用 `RENDER_EXTERNAL_URL` | 在管理员创建账号 / 重置密码弹窗中展示的登录地址；自定义域名时手动设置 |
| `COLLECTION_TRUST_PROXY` | Render 上自动为 `1`，其他环境 `0` | 开启后使用 `X-Forwarded-For` 的首个 IP 作为审计 / 限速来源；仅在可信反向代理后开启 |
| `COLLECTION_SECURE_COOKIES` | 公开地址为 `https://` 时自动开启 | 强制设置或取消会话 Cookie 的 `Secure` 标志 |
| `COLLECTION_ALLOW_REGISTRATION` | `1` | 设为 `0` 关闭登录页自助注册，只能由管理员创建账号 |
| `MAX_UPLOAD_MB` | `2048` | 单个上传文件的大小上限（MB），重启服务后生效 |
| `SESSION_HOURS` | `12` | 未勾选“保持登录”的会话时长 |
| `REMEMBER_DAYS` | `30` | 勾选“保持登录”的会话时长 |
| `COLLECTION_ADMIN_USERNAME` | `admin` | 首次初始化时的管理员用户名 |
| `COLLECTION_ADMIN_PASSWORD` | 随机生成 | 首次初始化时的管理员密码；生产使用建议让程序随机生成 |
| `COLLECTION_PYTHON` | 自动查找 `python.exe` | Windows 启动脚本使用的 Python 路径 |

示例：

```powershell
# PowerShell
$env:COLLECTION_PORT = "9000"
$env:COLLECTION_DATA_DIR = "D:\shiguang-data"
python server.py
```

```bash
# bash
COLLECTION_PORT=9000 COLLECTION_DATA_DIR=/srv/shiguang-data python3 server.py
```

> 修改端口后，请同步更新防火墙规则（`allow-firewall.ps1 -Port 新端口`）。修改 `COLLECTION_ADMIN_USERNAME` / `COLLECTION_ADMIN_PASSWORD` 只在数据库首次初始化时生效。

## 目录结构

```text
.
├─ server.py                      # 后端：HTTP 服务、SQLite、鉴权、权限、上传、流媒体
├─ Dockerfile / .dockerignore     # Docker 镜像构建
├─ docker-compose.yml             # Docker Compose（命名卷持久化）
├─ .env.example                   # Compose 环境变量模板
├─ render.yaml                    # Render Blueprint（Web Service + 持久化磁盘）
├─ .python-version                # Render Python 版本
├─ DEPLOYMENT.md                  # 云端部署详细步骤
├─ web/
│  ├─ index.html                  # 单页应用骨架与 SVG 图标集
│  ├─ app.css                     # 响应式界面样式
│  ├─ app.js                      # 前端交互逻辑
│  ├─ favicon.svg / icon-*.png    # 图标
│  └─ manifest.webmanifest        # PWA 清单
├─ scripts/
│  ├─ start-server.ps1 / stop-server.ps1
│  ├─ install.ps1                 # 首次部署 / 更新快捷方式与自启
│  ├─ allow-firewall.ps1          # 仅本地子网的 Windows 防火墙规则
│  ├─ show-info.ps1               # 状态与访问地址
│  └─ make_icons.py               # 重新生成 PNG 图标（需要 Pillow）
├─ tests/
│  ├─ test_api.py                 # 10 组接口自动化测试（仅标准库）
│  ├─ test_cloud_mode.py          # 9 项云端 PORT / HTTPS Cookie / 代理 IP / 注册开关测试
│  ├─ browser_check.mjs           # 无头 Chrome 端到端检查（82 项）
│  ├─ prod_browser_smoke.mjs      # 已运行实例的只读浏览器冒烟
│  ├─ smoke_prod.py               # 已运行实例的只读接口 / 部署冒烟
│  └─ e2e_fixtures/               # 浏览器检查的测试素材
├─ docs/screenshots/              # README 截图
├─ .github/workflows/tests.yml    # GitHub Actions：19 项测试、JS 语法检查、Docker 构建验证
├─ requirements.txt               # 无第三方运行时依赖（仅说明）
└─ .gitignore
```

运行后还会生成（已被 `.gitignore` 忽略）：

- `data/`：数据库、上传文件、日志；
- `ADMIN_CREDENTIALS.txt`：初始管理员凭据；
- `.e2e/`：浏览器检查的输出目录。

## 测试

### 接口自动化测试（无需浏览器）

```bash
python -m unittest discover -s tests -v
```

测试使用临时目录与临时端口，不会修改正式数据，共 **19 项**：覆盖注册 / 登录 / 会话、跨账号隔离、文件与媒体上传、链接、Range 请求、管理员权限增删、角色 / 状态变更、密码重置、CSRF、登出失效、文件名穿越、危险类型、字段校验、大小限制、个人资料与密码修改，以及云部署相关的 `PORT` 回退、Render 公开地址、HTTPS `Secure` Cookie、代理来源 IP 审计和关闭自助注册。

### 浏览器端到端检查（可选）

需要：

- Node.js 22 或更高版本（使用内置 `fetch` 与 `WebSocket`）
- Chrome 或 Edge 浏览器
- 一个使用**隔离测试数据目录**的拾光集实例（不要对正式数据库运行）

PowerShell 示例（一个终端启动隔离实例）：

```powershell
$env:COLLECTION_DATA_DIR = "$PWD\.e2e\data"
$env:COLLECTION_PORT = "8788"
$env:COLLECTION_HOST = "127.0.0.1"
$env:COLLECTION_ADMIN_PASSWORD = "UiAdminTest123!"
$env:COLLECTION_CREDENTIALS_FILE = "$PWD\.e2e\ADMIN_CREDENTIALS.txt"
python server.py
```

另一个终端运行检查：

```powershell
$env:BASE_URL = "http://127.0.0.1:8788"
$env:ADMIN_USER = "admin"
$env:ADMIN_PASS = "UiAdminTest123!"
node tests/browser_check.mjs
```

检查会创建测试账号、上传 `tests/e2e_fixtures/` 中的素材、播放真实的 MP3 / MP4、验证权限变化与手机端布局，截图与报告输出到 `.e2e/screens/`。如 Chrome 不在默认位置，可设置 `CHROME_PATH`。该检查默认针对本地隔离实例，测试结束后可删除 `.e2e/`。

### 对已运行实例的只读冒烟（可选）

```powershell
# 接口 / 部署检查；默认读取 ADMIN_CREDENTIALS.txt
python tests/smoke_prod.py --base http://127.0.0.1:8787

# 浏览器冒烟；会执行管理员登录 / 登出
$env:ADMIN_PASS = "<管理员密码>"
$env:BASE_URL = "http://127.0.0.1:8787"
node tests/prod_browser_smoke.mjs
```

如果管理员已经改过密码，`smoke_prod.py` 可通过 `--password` 传入新密码；`prod_browser_smoke.mjs` 使用 `ADMIN_PASS` 环境变量。各项冒烟检查不会创建账号、收藏或修改权限。

### 持续集成

`.github/workflows/tests.yml` 会在 push 与 pull request 时自动运行：

- Python 语法检查与 19 项 `unittest` 测试（含云部署模式）；
- `node --check` 校验前端与浏览器检查脚本的 JavaScript 语法；
- `docker compose config` 校验 Compose 配置，并执行 `docker build` 验证镜像可构建。

浏览器端到端检查需要图形浏览器环境，未放入默认 CI，建议在本地发布前运行。

## 数据、备份与升级

- 所有持久数据都在 `data/` 与 `ADMIN_CREDENTIALS.txt` 中。
- 备份：先停止服务，再完整复制 `data/` 与 `ADMIN_CREDENTIALS.txt`；恢复后重新启动。
- 升级：停止服务，更新 `server.py` 与 `web/`，再启动；静态资源带版本参数，刷新页面即可。
- 服务不会自动清理数据，也没有内置自动备份、回收站或版本历史。
- 修改管理员密码后，`ADMIN_CREDENTIALS.txt` 不会自动更新。

## 安全设计与已知边界

- **鉴权**：PBKDF2-HMAC-SHA256（310,000 次迭代，随机盐）；会话令牌仅保存 SHA-256 摘要；登出删除服务端会话；修改 / 重置密码与停用账号会撤销旧会话。
- **CSRF**：所有改变状态的接口要求 `X-CSRF-Token`（注册与登录入口除外）。
- **隔离**：收藏相关 SQL 始终带当前用户条件；访问他人收藏返回 404；管理员接口单独校验角色；管理员无法查看其他成员收藏。
- **上传**：存储文件名为随机 UUID；原始文件名只作展示并清理路径分隔符与控制字符；HTML / SVG / JS / XML 等可执行类型强制以 `application/octet-stream` 附件下载，不提供内联；图片与音视频按白名单 MIME 内联，带 `nosniff` 与沙箱 CSP；下载需要 `download_files` 权限。
- **XSS / 点击劫持**：前端对用户内容做 HTML 转义；严格 CSP（脚本仅 `self`，无内联脚本）；`X-Frame-Options: DENY`；外链带 `rel="noopener noreferrer"`。
- **暴力尝试**：按来源 IP 对登录 / 注册失败限速（12 次 / 10 分钟，内存状态，重启后清空）。
- **传输**：局域网默认 HTTP，没有 HTTPS。不要在公共 Wi-Fi 或不可信网络上直接使用；公网访问请使用 HTTPS 或私有组网。
- **容量**：默认单文件上限 2 GB，不设账号总配额；磁盘写满时上传会失败并清理临时文件。
- **账号找回**：没有邮件 / 短信找回功能；成员忘记密码由管理员重置。没有内置的管理员密码找回入口。
- **浏览器**：面向现代 Chrome / Edge / Safari / Firefox；无离线缓存，断网后无法继续访问电脑上的服务。
- **依赖**：应用运行不需要任何第三方 Python 包或 npm 包；`scripts/make_icons.py` 可选依赖 Pillow。

## 测试素材与第三方说明

`tests/e2e_fixtures/` 中：

- `cover.png`、`旅行清单.txt`、`设计参考.html`、`项目资料.pdf` 为本项目生成的测试素材；
- `夜航.mp3` 来自 W3Schools 公开示例 `https://www.w3schools.com/html/horse.mp3`；
- `海边的傍晚.mp4` 来自 W3Schools 公开示例 `https://www.w3schools.com/html/mov_bbb.mp4`。

这些素材仅用于自动化测试，不随正式数据目录分发。

## 许可证

本项目未默认附带开源许可证。如果希望允许他人使用、修改和再分发，请在发布前自行添加合适的 `LICENSE` 文件（例如 MIT、Apache-2.0 等）。
