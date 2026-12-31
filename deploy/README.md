# Nextcloud + Gitea 自建私有云部署手册

这是「个人综合管理空间」的第二层：真正存放文件、文档和代码的自建服务。
已经上线的网关门户负责**索引、分层、检索和导出**；本方案负责**存数据**。

```
浏览器 / WPS / git 客户端
        │  HTTPS（Caddy 自动签发证书）
        ├── cloud.example.com ──► Nextcloud ──► MariaDB + Redis
        └── git.example.com   ──► Gitea     ──► MariaDB
                                        └── 文件落在 ./data
```

## 1. 前置准备

| 项目 | 要求 |
| --- | --- |
| 服务器 | 2 核 4G、40G 以上系统盘，Ubuntu 22.04 / Debian 12 |
| 软件 | Docker Engine + Docker Compose v2 插件 |
| 域名 | 两条 A 记录：`cloud.example.com`、`git.example.com` 指向服务器公网 IP |
| 端口 | 放行 80、443（证书签发必需）、2222（git over ssh，可改） |
| 备案 | 国内服务器需完成 ICP 备案，否则 80/443 会被拦截 |

数据盘建议单独挂载到 `/data`，然后把 `DATA_ROOT` 指过去，扩容和备份都更省事。

## 2. 部署

```bash
# 1) 上传 deploy 目录到服务器，例如 /opt/deploy
cd /opt/deploy

# 2) 一键初始化（自动生成随机口令、建目录、建库、启动、建管理员）
sudo CLOUD_DOMAIN=cloud.example.com \
     GIT_DOMAIN=git.example.com \
     ACME_EMAIL=you@example.com \
     DATA_ROOT=/data/pcloud \
     sh bootstrap.sh

# 3) 查看口令
sudo cat .env
```

脚本跑完后访问 `https://cloud.example.com` 和 `https://git.example.com`。
证书首次签发通常需要 10–60 秒，浏览器提示不安全时稍等重试。

如果不想自动化，也可以手工执行：复制 `.env.example` 为 `.env` 并填好口令 → 创建数据目录并
`chown 33:33 nextcloud` / `chown 1000:1000 gitea` / `chown 999:999 db` → 先 `docker compose up -d db`
→ 手工建 gitea 库 → 再 `docker compose up -d`。

## 3. 首次配置

**Nextcloud**

1. 用 `.env` 里的管理员账号登录。
2. 设置 → 基本信息：时区选 `Asia/Shanghai`，后台任务选 **Cron**。
3. 系统概览里若提示「缺少推荐的 PHP 模块 / 数据库缓存未配置」以外的红项再处理；Redis 已经配好，正常不会报缓存问题。
4. 应用市场里建议安装：`Passwords`（密码库）、`End-to-End Encryption`（桌面端开启用）。

**Gitea**

1. 用 `gitadmin` 登录，改密码。
2. 管理后台确认「禁止用户注册」为开启（compose 已设 `DISABLE_REGISTRATION=true`）。
3. 新建仓库时默认私有（已由 `DEFAULT_PRIVATE=private` 保证）。

## 4. 保密分级怎么落到目录上

和门户里的 L1–L4 保持一致，避免两套心智模型：

| 等级 | 存放位置 | 具体做法 |
| --- | --- | --- |
| L1 公开 | Nextcloud `L1-公开/` | 游戏攻略、生活内容，普通同步即可 |
| L2 内部 | Nextcloud `L2-内部/`、Gitea 私有仓库 | 个人成长记录、学习笔记 |
| L3 机密 | Nextcloud `L3-机密/`、Gitea 私有仓库 | 软件设计文档、方案、代码；Gitea 开分支保护 |
| L4 绝密 | Nextcloud `L4-绝密/`（**端到端加密文件夹**） | 口令凭据；网页端无法解密，只能客户端打开 |

关键点：

- L4 一定用 Nextcloud 桌面/手机客户端的「端到端加密」建文件夹。服务端只有密文，即使服务器被拖库也读不到内容。
- 不要把口令写进 Gitea 仓库，即使仓库是私有的——`.env`、`config` 这类文件永远走 L4 目录或门户的密码库。
- 门户里的密码条目是加密后单独存储的，和 Nextcloud 的 L4 目录互为备份，两边不要放同一份口令的同一用途。

## 5. WPS 对接

三种方式，按顺手的程度选：

**方式一：WebDAV 直接连接（推荐，无需装客户端）**

- Nextcloud 的 WebDAV 地址：`https://cloud.example.com/remote.php/dav/files/<用户名>/`
- 打开 WPS → 文件 → 打开 → 云文档/添加云服务 → WebDAV，填入上面的地址和你的 Nextcloud 账号密码。
- 部分 WPS 版本没有 WebDAV 入口时，改用系统级挂载（Windows「映射网络驱动器」、macOS「连接服务器」），再用 WPS 打开挂载出来的 `Z:` / `/Volumes` 路径。

**方式二：桌面同步 + 本地打开**

装 Nextcloud 桌面客户端，把常用目录同步到本地，WPS 直接编辑本地文件，保存后自动回传。这种方式对 L4 的端到端加密文件夹同样适用。

**方式三：从门户导出后进 WPS**

门户的「导出 / WPS」生成 `.doc` / `.csv`，双击就能用 WPS 打开；需要长期归档的，再另存进 Nextcloud 的对应等级目录。适合把门户里的条目沉淀成正式文档。

## 6. 和已上线的门户打通

门户左侧已经预留了两个入口，配置环境变量即可变成可点击的跳转：

| 变量 | 值 |
| --- | --- |
| `NEXTCLOUD_URL` | `https://cloud.example.com` |
| `GITEA_URL` | `https://git.example.com` |

修改方式是重新部署门户：在部署配置的 runtime 环境变量里加上这两项，重新发布一次即可。

## 7. 备份与恢复

```bash
# 手工备份
sudo sh backup.sh

# 每天 3:20 自动备份，保留 7 天
sudo crontab -e
20 3 * * * cd /opt/deploy && KEEP_DAYS=7 sh backup.sh >> /var/log/pcloud-backup.log 2>&1
```

产物在 `$DATA_ROOT/backup/`：`db-<时间>.sql.gz` + `files-<时间>.tar.gz`。
脚本会自动开关 Nextcloud 维护模式，避免备份期间写入不一致。

异地副本（强烈建议，本地备份救不了盘坏）：把 `backup` 目录用 `restic` 推到对象存储即可，
按量计费，几十 G 通常每月几元。

恢复步骤：

```bash
cd /opt/deploy
docker compose down

# 1) 还原文件（注意保持目录名）
sudo tar -xzf $DATA_ROOT/backup/files-<时间>.tar.gz -C $DATA_ROOT

# 2) 还原数据库
docker compose up -d db
gunzip -c $DATA_ROOT/backup/db-<时间>.sql.gz | \
  docker compose exec -T -e MYSQL_PWD="$DB_ROOT_PASSWORD" db mariadb -uroot

# 3) 修正属主后启动
sudo chown -R 33:33 $DATA_ROOT/nextcloud
sudo chown -R 1000:1000 $DATA_ROOT/gitea
docker compose up -d
```

## 8. 升级

```bash
cd /opt/deploy
sudo sh backup.sh          # 先备份
docker compose pull
docker compose up -d
docker compose exec -u 33 nextcloud php occ upgrade
docker compose exec -u 33 nextcloud php occ maintenance:repair --include-expensive
```

跨大版本升级 Nextcloud 时不要跳过主版本（例如 28 → 29 → 30），一次一级升。
Gitea 升级前同样先备份，且不支持跨小版本回退。

## 9. 成本（参考区间）

| 项目 | 费用 |
| --- | --- |
| 2C4G 轻量服务器 | 约 60–120 元/月，年付通常更低 |
| 域名 | 约 30–80 元/年 |
| 对象存储异地备份 | 约 1–10 元/月 |
| HTTPS 证书 | 0 元（Let's Encrypt 自动续期） |

合计约 1000 元/年以内。想再省，可以只保留 Nextcloud，把 Gitea 换成 Gitea 的独立二进制或直接用门户托管代码链接。

## 10. 加固清单

- [ ] 关闭 root 密码登录，只留密钥（`/etc/ssh/sshd_config`）
- [ ] 防火墙只放行 22、80、443、2222
- [ ] `.env` 权限保持 600，绝不进任何仓库
- [ ] Gitea 关闭公开注册，开启双因素认证
- [ ] Nextcloud 开启双因素认证，核对系统概览无红色告警
- [ ] L4 目录使用端到端加密，密钥/恢复短语离线保存
- [ ] 备份任务跑通并**实际演练一次恢复**

## 11. 常见问题

**证书签发失败**：检查 80 端口是否被占用（`ss -lntp | grep :80`）、域名是否已解析到本机、服务器所在网络是否能出站访问 Let's Encrypt。国内机房若 80 端口受限，需要给 Caddy 换成 DNS 挑战方式。

**Nextcloud 提示「通过不信任的域名访问」**：把新域名加到 `.env` 的 `CLOUD_DOMAIN` 并重启容器，或执行
`docker compose exec -u 33 nextcloud php occ config:system:set trusted_domains 1 --value=你的域名`。

**上传大文件失败**：确认 `PHP_UPLOAD_LIMIT` 已生效（`docker compose exec -u 33 nextcloud php -i | grep upload_max_filesize`），并检查磁盘剩余空间。

**git clone 连不上**：SSH 走的是宿主 2222 端口，地址写作 `ssh://git@git.example.com:2222/用户名/仓库.git`；HTTPS 方式直接用 `https://git.example.com/用户名/仓库.git`。

**内存告急**：`docker stats` 看谁在吃；常见是 Nextcloud 的 PHP 进程，可把 `PHP_MEMORY_LIMIT` 降到 384M，或给服务器加 swap。
