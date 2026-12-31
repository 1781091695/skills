#!/bin/sh
# 一键初始化：生成 .env、建数据目录、创建 Gitea 库、启动全部服务、创建 Gitea 管理员
# 用法：sudo CLOUD_DOMAIN=cloud.example.com GIT_DOMAIN=git.example.com ACME_EMAIL=you@example.com sh bootstrap.sh
set -eu

cd "$(dirname "$0")"

if [ "$(id -u)" -ne 0 ]; then
  echo "请使用 root 或 sudo 执行：需要调整数据目录属主" >&2
  exit 1
fi

command -v docker >/dev/null 2>&1 || { echo "未检测到 docker，请先安装 Docker Engine 与 compose 插件" >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "未检测到 docker compose v2 插件" >&2; exit 1; }

CLOUD_DOMAIN="${CLOUD_DOMAIN:-cloud.example.com}"
GIT_DOMAIN="${GIT_DOMAIN:-git.example.com}"
ACME_EMAIL="${ACME_EMAIL:-admin@example.com}"
DATA_ROOT="${DATA_ROOT:-./data}"
ADMIN_USER="${ADMIN_USER:-admin}"

gen() {
  LC_ALL=C tr -dc 'A-Za-z0-9' < /dev/urandom | head -c 24
}

if [ -f .env ]; then
  echo "已存在 .env，跳过生成；如需重建请先备份并删除该文件"
else
  NEXTCLOUD_ADMIN_PASSWORD="$(gen)"
  cat > .env <<EOF
TZ=Asia/Shanghai
DATA_ROOT=$DATA_ROOT
CLOUD_DOMAIN=$CLOUD_DOMAIN
GIT_DOMAIN=$GIT_DOMAIN
ACME_EMAIL=$ACME_EMAIL

DB_ROOT_PASSWORD=$(gen)
NEXTCLOUD_DB_PASSWORD=$(gen)
NEXTCLOUD_ADMIN_USER=$ADMIN_USER
NEXTCLOUD_ADMIN_PASSWORD=$NEXTCLOUD_ADMIN_PASSWORD
GITEA_DB_PASSWORD=$(gen)
GITEA_ADMIN_USER=gitadmin
GITEA_ADMIN_PASSWORD=$(gen)
EOF
  chmod 600 .env
  echo "已生成 .env（含随机口令，权限 600）"
fi

set -a
. ./.env
set +a

echo "准备数据目录：$DATA_ROOT"
mkdir -p "$DATA_ROOT/nextcloud" "$DATA_ROOT/db" "$DATA_ROOT/gitea" "$DATA_ROOT/caddy/data" "$DATA_ROOT/caddy/config" "$DATA_ROOT/backup"

# 容器内运行用户与宿主目录属主必须匹配
chown -R 33:33 "$DATA_ROOT/nextcloud"
chown -R 1000:1000 "$DATA_ROOT/gitea"
chown -R 999:999 "$DATA_ROOT/db"

echo "启动数据库"
docker compose up -d db

printf '等待数据库就绪'
i=0
while [ "$i" -lt 60 ]; do
  if docker compose exec -T db healthcheck.sh --connect --innodb_initialized >/dev/null 2>&1; then
    echo " 就绪"
    break
  fi
  printf '.'
  sleep 3
  i=$((i + 1))
done
if [ "$i" -ge 60 ]; then
  echo ""
  echo "数据库启动超时，请查看：docker compose logs db" >&2
  exit 1
fi

echo "创建 Gitea 数据库与账号"
docker compose exec -T -e MYSQL_PWD="$DB_ROOT_PASSWORD" db mariadb -uroot -e "
CREATE DATABASE IF NOT EXISTS gitea DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
CREATE USER IF NOT EXISTS 'gitea'@'%' IDENTIFIED BY '$GITEA_DB_PASSWORD';
ALTER USER 'gitea'@'%' IDENTIFIED BY '$GITEA_DB_PASSWORD';
GRANT ALL PRIVILEGES ON gitea.* TO 'gitea'@'%';
FLUSH PRIVILEGES;"

echo "启动全部服务"
docker compose up -d

printf '等待 Gitea 初始化'
i=0
created=0
while [ "$i" -lt 40 ]; do
  if docker compose exec -T -u git gitea gitea admin user create \
      --username "$GITEA_ADMIN_USER" \
      --password "$GITEA_ADMIN_PASSWORD" \
      --email "$ACME_EMAIL" \
      --admin \
      --must-change-password=false >/dev/null 2>&1; then
    created=1
    echo " 管理员已创建"
    break
  fi
  printf '.'
  sleep 3
  i=$((i + 1))
done

echo ""
echo "============ 初始化完成 ============"
echo "Nextcloud ：https://$CLOUD_DOMAIN   账号 $NEXTCLOUD_ADMIN_USER / 口令见 .env"
echo "Gitea     ：https://$GIT_DOMAIN   账号 $GITEA_ADMIN_USER / 口令见 .env"
echo "Git SSH   ：ssh://git@${GIT_DOMAIN}:2222"
if [ "$created" -eq 0 ]; then
  echo "注意：Gitea 管理员未自动创建，请执行："
  echo "  docker compose exec -u git gitea gitea admin user create --username $GITEA_ADMIN_USER --admin --email $ACME_EMAIL"
fi
echo "证书首次签发通常需要 10-60 秒，若浏览器提示不安全请稍候重试"
echo "==================================="
