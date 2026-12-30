# 云端部署指南（Render / Docker）

本项目是 **Python 后端 + SQLite + 上传文件存储**，必须运行在能够执行 `server.py` 并保存磁盘数据的环境中。

> GitHub 仓库和 GitHub Pages 只能存代码 / 托管静态页面，**不能运行本项目**。  
> 正确做法是：代码放在 GitHub；把运行实例部署到 Render（或自己的 Docker 主机）。  
> 手机、电脑访问的是云服务地址（例如 `https://shiguang-collection.onrender.com/`），不是 GitHub Pages 地址。

可以按自己的情况选择：

| 方式 | 适合场景 | 公网 HTTPS | 数据持久化 | 需要准备 |
| --- | --- | --- | --- | --- |
| **A. Render Blueprint** | 想尽快获得公网登录地址 | Render 自动提供 | Render 持久化磁盘（付费实例） | GitHub 仓库 + Render 账号 |
| **B. Docker Compose** | 有云服务器 / VPS，或想完全自控 | 需自备 Nginx / Caddy 等 | Docker Volume | 一台可运行 Docker 的服务器 |
| C. 继续使用本机局域网部署 | 只在家 / 办公室使用 | 否（局域网 HTTP） | 本机 `data/` | 一台常开的电脑 |

## 一、已经添加的云部署文件

| 文件 | 用途 |
| --- | --- |
| `Dockerfile` | 构建运行镜像：Python 3.12、仅复制后端与前端、数据目录 `/data`、健康检查 |
| `.dockerignore` | 防止 `.env`、`data/`、`ADMIN_CREDENTIALS.txt` 等进入镜像 |
| `docker-compose.yml` | 一条命令启动容器，映射端口 `8787`，挂载命名卷 `shiguang_data` |
| `.env.example` | Docker Compose 环境变量模板（复制为 `.env` 后填写） |
| `render.yaml` | Render Blueprint：Python Web Service + 5 GB 持久化磁盘 + `/var/data` 数据目录 |
| `.python-version` | 指定 Python `3.12.6` |
| `.github/workflows/tests.yml` | push / PR 时自动跑 19 项测试、JS 语法检查、Compose 校验和 Docker 镜像构建 |

服务端也已针对云环境做了适配：

- 读取平台注入的 `PORT`（`COLLECTION_PORT` 仍优先，方便本机自定义端口）。
- Render 上自动识别 `RENDER_EXTERNAL_URL` 作为公开地址，生成账号 / 重置密码时展示正确的 HTTPS 登录地址。
- 公开地址为 `https://` 时，Cookie 自动加上 `Secure` 标志。
- 在 Render 上（或设置 `COLLECTION_TRUST_PROXY=1` 时）使用 `X-Forwarded-For` 的首个 IP 作为审计日志 / 登录限速的来源 IP。
- 新增 `COLLECTION_ALLOW_REGISTRATION`（默认 `1`）：设为 `0` 时关闭登录页自助注册，只能由管理员在「权限管理 → 新建账号」创建账号。`render.yaml` 默认设为 `0`，避免公网陌生人随意注册占用磁盘。
- `/api/config` 公开接口会告诉登录页是否开放注册。

## 二、方式 A：Render Blueprint（推荐，直接得到公网 HTTPS 登录页）

### 0. 准备工作

1. 一个 GitHub 仓库，根目录包含最新代码（至少包含 `server.py`、`web/`、`Dockerfile`、`render.yaml`、`requirements.txt`、`.python-version`）。
2. 一个 Render 账号：<https://dashboard.render.com/register>。
3. Render 的持久化磁盘需要付费实例。`render.yaml` 中使用的是 `0.5c-512mb`（512 MB 内存）+ `5 GB` 磁盘；具体价格以 Render 页面为准：<https://render.com/pricing>。
   - **不要为了免费而删除磁盘**：没有持久化磁盘时，服务重启 / 重新部署会丢失数据库、账号和上传文件。Render 的 `free` 实例不提供数据持久化。

### 1. 把最新代码上传到 GitHub

把项目根目录的这些新增 / 变更文件提交到 GitHub 仓库（`main` 分支）：

```text
Dockerfile
.dockerignore
docker-compose.yml
.env.example
render.yaml
.python-version
DEPLOYMENT.md
README.md
.gitignore
server.py
web/app.js
web/app.css
web/index.html
tests/test_cloud_mode.py
tests/test_api.py
tests/browser_check.mjs
tests/prod_browser_smoke.mjs
tests/smoke_prod.py
.github/workflows/tests.yml
```

> 不需要把 `data/`、`ADMIN_CREDENTIALS.txt`、`.env` 上传到 GitHub；它们应保持在 `.gitignore` 中。

### 2. 在 Render 创建 Blueprint

1. 登录 <https://dashboard.render.com/>。
2. 点击 **New → Blueprint**（或 **New + → Blueprint**）。
3. 按提示连接 GitHub 并选择存放本项目代码的仓库。
4. Render 会读取仓库根目录的 `render.yaml`，显示将创建的 Web Service `shiguang-collection`、5 GB 磁盘和需要填写的环境变量。
5. 在环境变量提示中填写：

   | 变量 | 填写内容 |
   | --- | --- |
   | `COLLECTION_ADMIN_PASSWORD` | **必填**。设置一个强密码（至少 8 位，同时含字母和数字），作为第一次启动时 `admin` 的密码。请立即保存到密码管理器。 |

   其余变量已在 `render.yaml` 中预填：

   | 变量 | 值 | 说明 |
   | --- | --- | --- |
   | `PYTHON_VERSION` | `3.12.6` | Render 原生 Python 运行时 |
   | `COLLECTION_HOST` | `0.0.0.0` | 必须监听所有网卡 |
   | `COLLECTION_DATA_DIR` | `/var/data` | 持久化磁盘挂载点 |
   | `COLLECTION_CREDENTIALS_FILE` | `/var/data/ADMIN_CREDENTIALS.txt` | 首次启动写入的初始凭据文件 |
   | `COLLECTION_ADMIN_USERNAME` | `admin` | 管理员用户名 |
   | `COLLECTION_ALLOW_REGISTRATION` | `0` | 关闭自助注册，成员由管理员创建；要开放可改为 `1` |
   | `COLLECTION_TRUST_PROXY` | `1` | 信任 Render 的代理头，用于真实 IP 审计 / 限速 |
   | `MAX_UPLOAD_MB` | `512` | 单文件上限，可按磁盘和需求调整 |

   `PORT` 由 Render 自动注入，**不需要也不要在 Render 上设置 `COLLECTION_PORT`**；程序会优先读取 `COLLECTION_PORT`，没有时才读取 `PORT`。

6. 确认实例类型与磁盘（默认已按 `0.5c-512mb` + `5 GB` 配置），点击 **Apply / Deploy Blueprint**。
7. 等待部署完成。Render 会通过 `/api/health` 做健康检查。
8. 部署成功后，在服务页面顶部复制 `https://<service-name>.onrender.com` 地址，例如：

   ```text
   https://shiguang-collection.onrender.com/
   ```

   用浏览器打开，应看到**拾光集的登录页**，而不是 README。

> 注意：Render 生成的 `onrender.com` 地址里的 `<service-name>` 可能因为名字已占用而带随机后缀；以 Dashboard 显示为准。

### 3. 登录和创建账号

- 管理员用户名：`admin`；密码：第 2 步填写的 `COLLECTION_ADMIN_PASSWORD`。
- 因为蓝图默认 `COLLECTION_ALLOW_REGISTRATION=0`，登录页不会显示「创建账号」。管理员登录后：

  **权限管理 → 新建账号**，设置用户名、显示名称、初始密码、角色和权限。

- 如果希望访客自行注册：在 Render 服务的 **Environment** 中添加 / 修改 `COLLECTION_ALLOW_REGISTRATION=1`，保存并等待重新部署。开放公网注册前请评估磁盘滥用风险。

### 4. 部署后验证

在你自己电脑的项目目录中运行（需要 Python 3.10+）：

```powershell
python tests/smoke_prod.py --base https://shiguang-collection.onrender.com --password "<你在 Render 填写的管理员密码>"
```

可选浏览器冒烟（需要 Node.js 22+ 和 Chrome / Edge）：

```powershell
$env:BASE_URL = "https://shiguang-collection.onrender.com"
$env:ADMIN_USER = "admin"
$env:ADMIN_PASS = "<管理员密码>"
node tests/prod_browser_smoke.mjs
```

检查内容包括：健康接口、登录页、安全响应头、管理员登录 / 退出、Cookie 属性、管理员接口、审计记录等。这些检查不会创建账号或修改权限。

### 5. 自定义域名

1. 在 Render 服务 → **Settings → Custom Domains** 添加你的域名，并按提示配置 DNS。
2. 添加环境变量 `COLLECTION_PUBLIC_URL=https://你的域名` 并保存。  
   原因：Render 的 `RENDER_EXTERNAL_URL` 始终是 `onrender.com` 地址；如果使用自定义域名，管理员「新建账号 / 重置密码」弹窗里的登录地址应显示你的域名。
3. Cookie 的 `Secure` 标志会自动生效。

### 6. 持久化、备份与更新

- 数据库、上传文件、日志、初始凭据文件都在 `/var/data`：

  ```text
  /var/data/collection.db
  /var/data/uploads/
  /var/data/ADMIN_CREDENTIALS.txt
  /var/data/logs/app.log
  ```

- Render 会对持久化磁盘自动创建每日快照并保留 7 天（这是 Render 的平台能力；快照恢复会丢失恢复点之后的数据，详见 Render 文档）。
- 重要数据建议额外手动备份：在 Render 服务的 **Shell** 中打包 `/var/data`，再通过 SCP 等方式下载。示例：

  ```bash
  tar -czf /tmp/shiguang-data-backup.tgz -C /var/data .
  ```

- 更新代码：把新代码推送到 GitHub 的 `main` 分支，蓝图开启 `autoDeploy: true` 会自动重新部署；`/var/data` 中的数据保留。
- 附加磁盘后不能横向扩容多个实例；部署期间会有一小段停机时间，这是 Render 对持久化磁盘服务的保护机制。
- 环境变量 `COLLECTION_ADMIN_PASSWORD` **只在数据库第一次初始化时生效**。以后改它不会修改已有管理员密码；请在站内「个人设置」修改。

### 7. 常见问题

| 现象 | 排查 |
| --- | --- |
| 部署失败，提示没有可用实例类型 / 磁盘 | 当前账号或区域不支持所选实例配置；在 Blueprint 中换一个可用区域（例如 `oregon`）或按 Render 提示调整实例类型，仍需保留磁盘以持久化数据。 |
| 页面一直 502 / 健康检查失败 | 打服务 Logs。确认没有设置 `COLLECTION_PORT`（应使用 Render 注入的 `PORT`）；确认启动命令是 `python server.py`、健康检查路径是 `/api/health`。 |
| 登录后提示账号不存在 | 首次部署时 `COLLECTION_ADMIN_PASSWORD` 还没生效就换过环境变量；以第一次成功创建数据库时的密码为准。 |
| 登录页没有「创建账号」 | 正常：蓝图默认关闭公开注册。管理员在站内创建，或把 `COLLECTION_ALLOW_REGISTRATION` 改为 `1`。 |
| 新增账号 / 重置密码弹窗里的地址不对 | 设置 `COLLECTION_PUBLIC_URL=https://你的最终访问地址` 后重新部署。 |
| 上传大文件超时或被拒 | Render 代理 / 实例规格可能有额外限制；本蓝图 `MAX_UPLOAD_MB=512`，可调小或换更大规格、更多磁盘。 |
| 想重新初始化数据 | 清空持久化磁盘上的数据（会删除全部账号、收藏和上传文件，无法恢复）。操作前务必先备份。 |

Render 参考文档：

- Blueprint YAML：<https://render.com/docs/blueprint-spec>
- Persistent Disks：<https://render.com/docs/disks>
- 默认环境变量（含 `RENDER_EXTERNAL_URL`）：<https://render.com/docs/environment-variables>
- Python 版本：<https://render.com/docs/python-version>
- 端口绑定说明：<https://render.com/docs/web-services#port-binding>

## 三、方式 B：Docker Compose（自备服务器 / VPS）

适用于任何安装了 Docker Engine + Docker Compose v2 的 Linux 云服务器，或安装了 Docker Desktop 的电脑。

### 1. 启动

```bash
cp .env.example .env
# 编辑 .env：至少把 COLLECTION_ADMIN_PASSWORD 改成强密码
docker compose up -d --build
docker compose ps
docker compose logs -f shiguang
```

打开 `http://服务器IP:8787/`。首次启动用 `.env` 中的管理员密码登录。

`.env` 中常用项：

- `COLLECTION_ADMIN_PASSWORD`：必填，首次初始化管理员账号时使用。
- `APP_PORT`：宿主机端口，默认 `8787`。
- `COLLECTION_ALLOW_REGISTRATION`：`1` 允许自助注册；`0` 仅管理员建号。
- `MAX_UPLOAD_MB`：单文件大小上限。

### 2. 放行防火墙

- 云厂商控制台的**安全组**放行 TCP `8787`（仅测试时直接开放；生产建议只放行 443/80 给反向代理）。
- 服务器本机防火墙（Ubuntu 的 UFW、firewalld 等）同步放行对应端口。

### 3. 配置 HTTPS 反向代理（生产推荐）

不要长期用裸 HTTP 暴露登录密码；在 Docker 前面放 Caddy / Nginx 等反向代理并启用 HTTPS。

以 Caddy 为例（域名已解析到服务器）：

```caddyfile
collection.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

然后在 `.env` 中设置：

```dotenv
COLLECTION_PUBLIC_URL=https://collection.example.com
COLLECTION_TRUST_PROXY=1
```

重建容器使环境变量生效：

```bash
docker compose up -d
```

此时 Cookie 会自动加上 `Secure`。如果前面没有反向代理，保持 `COLLECTION_TRUST_PROXY=0`，不要信任客户端伪造的 `X-Forwarded-For`。

### 4. 数据卷、备份与升级

- 数据保存在 Docker 命名卷 `shiguang_data`，容器内挂载到 `/data`。
- 备份（示例）：

  ```bash
  docker run --rm -v shiguang-collection_shiguang_data:/data -v "$PWD":/backup alpine \
    tar -czf /backup/shiguang-data-$(date +%F).tgz -C /data .
  ```

  实际卷名可用 `docker volume ls` 查看（通常是 `<目录名>_shiguang_data`）。
- 恢复：先 `docker compose down`，再用新容器将备份解压回卷，最后 `docker compose up -d`。
- 更新：

  ```bash
  git pull
  docker compose up -d --build
  ```

  命名卷中的数据保留。
- 不想使用 Compose 时，也可以直接使用 Dockerfile：

  ```bash
  docker build -t shiguang-collection .
  docker run -d --name shiguang -p 8787:8787 \
    -e COLLECTION_ADMIN_PASSWORD='换成强密码' \
    -v shiguang_data:/data --restart unless-stopped shiguang-collection
  ```

### 5. 关于 Docker 验证

如果本机已安装 Docker，可先执行 `docker compose config --quiet` 与 `docker build -t shiguang-collection .` 自检；即使本机没装 Docker，推送到 GitHub 后也会由 Actions 的 `docker-config` job 自动执行这两步。此外，本项目已用等价的云端环境变量（`PORT`、HTTPS 公开地址、可信代理、关闭注册）模拟云环境，验证了：

- `PORT` 绑定、公开地址、HTTPS `Secure` Cookie、代理来源 IP 审计、关闭注册开关、管理员登录与退出等流程。
- 对应的自动化测试位于 `tests/test_cloud_mode.py`；GitHub Actions 的 `docker-config` job 负责镜像构建验证。

## 四、方式 C：Render 手动创建（不用 Blueprint）

如果 Render 没有识别到 Blueprint，可以在 Dashboard 手动创建：

1. **New → Web Service**，连接 GitHub 仓库。
2. Language 选 **Python 3**，Region 选离用户近的区域（如 Singapore）。
3. Build Command：`pip install -r requirements.txt`
4. Start Command：`python server.py`
5. Instance Type：选带持久化磁盘的付费类型（如 `0.5c-512mb`）。
6. Advanced：
   - Health Check Path：`/api/health`
   - 添加磁盘：Name `shiguang-data`，Mount Path `/var/data`，Size 5 GB。
   - 环境变量：

     ```text
     PYTHON_VERSION=3.12.6
     COLLECTION_HOST=0.0.0.0
     COLLECTION_DATA_DIR=/var/data
     COLLECTION_CREDENTIALS_FILE=/var/data/ADMIN_CREDENTIALS.txt
     COLLECTION_ADMIN_USERNAME=admin
     COLLECTION_ADMIN_PASSWORD=<强密码>
     COLLECTION_ALLOW_REGISTRATION=0
     COLLECTION_TRUST_PROXY=1
     MAX_UPLOAD_MB=512
     ```

   - 不要手动设置 `COLLECTION_PORT`；让应用使用平台注入的 `PORT`。
7. 点击 **Create Web Service**，等待部署完成并访问 `https://<service-name>.onrender.com/`。

## 五、其他平台

- **Railway / Fly.io / 其他 Docker 平台**：使用仓库中的 `Dockerfile` 构建即可。
  - 必须把持久化卷挂载到 `/data`（否则容器文件系统是临时的，重启会丢数据）。
  - 设置 `COLLECTION_ADMIN_PASSWORD`、`COLLECTION_DATA_DIR=/data`、`COLLECTION_CREDENTIALS_FILE=/data/ADMIN_CREDENTIALS.txt`；平台通常注入 `PORT`，应用会自动使用。
  - 设置 `COLLECTION_PUBLIC_URL=https://你的公网域名`，让账号弹窗显示正确地址并自动启用 `Secure` Cookie。
  - 如果平台自动提供的 HTTPS 域名与 `COLLECTION_PUBLIC_URL` 不一致，以实际访问域名为准。
- **平台免费方案**：部分平台免费实例没有持久化磁盘或会休眠；如果没有卷可挂载，只能用于临时演示，**不适合保存真实资料**。
- **不支持本项目的平台**：纯静态托管（GitHub Pages、Netlify 静态站点等）没有 Python 运行时与持久化磁盘，不能作为完整登录 / 上传服务的运行环境。

## 六、上线前安全检查

- [ ] 使用强管理员密码，不要使用示例值；不要把 `COLLECTION_ADMIN_PASSWORD`、`.env`、`ADMIN_CREDENTIALS.txt` 提交到 GitHub。
- [ ] 公网环境确认访问地址是 HTTPS；Cookie 带 `Secure`。
- [ ] 如果不需要陌生人注册，保持 `COLLECTION_ALLOW_REGISTRATION=0`，由管理员建号。
- [ ] 只保留一个实例挂载同一块持久化磁盘（SQLite 不适合多实例同时写）。
- [ ] 设置合理 `MAX_UPLOAD_MB` 与磁盘容量，留意存储占用。
- [ ] 保存好管理员密码；定期备份 `/var/data`。
- [ ] 不要将 `8787` 端口直接暴露在公网；通过云平台的 HTTPS 入口或反向代理访问。
- [ ] 部署后执行 `tests/smoke_prod.py` 与 `tests/prod_browser_smoke.mjs`，确认登录、权限管理与安全头正常。

## 七、最终会得到的地址

部署成功后：

- Render 服务地址（示例）：`https://shiguang-collection.onrender.com/`
- 打开后是登录页（不是 README）。
- GitHub 仓库和 GitHub Pages 仅用于源码与项目介绍；可在 GitHub 仓库设置中关闭 Pages，避免混淆。
- 实际地址以 Render Dashboard 中服务的 **URL** 为准。
