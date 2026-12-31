#!/bin/sh
set -eu

rm -rf dist
mkdir -p dist
cp server.js package.json run.sh dist/
cp -R public data dist/
chmod 755 dist/run.sh

# 启动产物完整性校验
test -f dist/server.js
test -f dist/run.sh
test -f dist/data/seed.json
test -f dist/public/index.html
test -f dist/public/app.js
test -f dist/public/styles.css
