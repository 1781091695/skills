#!/bin/sh
# 备份：数据库逻辑导出 + Nextcloud/Gitea 文件目录打包，默认保留 7 天
# 用法：sudo sh backup.sh            备份到 $DATA_ROOT/backup
#      sudo KEEP_DAYS=30 sh backup.sh 保留 30 天
set -eu

cd "$(dirname "$0")"

if [ ! -f .env ]; then
  echo "缺少 .env，请先运行 bootstrap.sh" >&2
  exit 1
fi

set -a
. ./.env
set +a

KEEP_DAYS="${KEEP_DAYS:-7}"
STAMP="$(date +%Y%m%d-%H%M%S)"
DEST="$DATA_ROOT/backup"
mkdir -p "$DEST"

restore_maintenance_mode() {
  docker compose exec -T -u 33 nextcloud php occ maintenance:mode --off >/dev/null 2>&1 || true
}
trap restore_maintenance_mode EXIT

echo "1/3 打开 Nextcloud 维护模式（避免备份期间写入不一致）"
docker compose exec -T -u 33 nextcloud php occ maintenance:mode --on >/dev/null 2>&1 || true

echo "2/3 导出数据库（nextcloud + gitea）"
docker compose exec -T -e MYSQL_PWD="$DB_ROOT_PASSWORD" db \
  mariadb-dump -uroot --single-transaction --quick --routines --events \
  --databases nextcloud gitea | gzip > "$DEST/db-$STAMP.sql.gz"

echo "3/3 打包文件目录"
tar -czf "$DEST/files-$STAMP.tar.gz" -C "$DATA_ROOT" nextcloud gitea

find "$DEST" -name '*.gz' -mtime "+$KEEP_DAYS" -delete

echo ""
echo "备份完成："
ls -lh "$DEST" | tail -n +2
echo ""
echo "恢复要点：先停服务 → 解包 files-*.tar.gz 到 $DATA_ROOT → 导入 db-*.sql.gz → 修正属主 → 启动"
