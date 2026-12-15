#!/bin/bash
# Обновить установленную копию расширения и перезапустить LSP-сервер — без
# переустановки .vsix и без действий пользователя в редакторе.
#
#   1. `npm run build` в typed1c (dist/src/cli/lsp.js и т.д.)
#   2. копирование исходников расширения в установленную копию VS Code
#      (~/.vscode-oss/extensions/typed-bsl.typed-bsl-0.1.0/ или ~/.vscode/extensions/...)
#   3. убить старые процессы `lsp.js` — LanguageClient перезапустит их сам
#
# Клиентский код (extension.js и т.д.) VS Code перечитает только после
# `Developer: Reload Window` — его делаем, когда менялись файлы расширения.
set -e
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

# 1. сборка
npm run build >/dev/null
echo "build: ok"

# 2. установленная копия
dest=""
for base in "$HOME/.vscode-oss/extensions" "$HOME/.vscode/extensions"; do
  if [ -d "$base/typed-bsl.typed-bsl-0.1.0" ]; then
    dest="$base/typed-bsl.typed-bsl-0.1.0"
    break
  fi
done
if [ -z "$dest" ]; then
  echo "установленная копия расширения не найдена — пропускаю копирование"
else
  cp "$root"/vscode/typed-bsl/src/*.js "$dest/src/"
  # Удалить .js, которых нет в исходнике (например, убранный completion-provider.js).
  for f in "$dest"/src/*.js; do
    name=$(basename "$f")
    [ -f "$root/vscode/typed-bsl/src/$name" ] || rm -f "$f"
  done
  ok=$(ls "$root"/vscode/typed-bsl/src/*.js | wc -l)
  echo "extension: синхронизировано $ok файлов → $dest"
fi

# 3. перезапустить сервер: kill старых, клиент поднимет новый
pids=$(pgrep -f 'typed1c/dist/src/cli/lsp\.js' || true)
if [ -n "$pids" ]; then
  kill $pids 2>/dev/null || true
  echo "lsp: остановлено процессов: $(echo "$pids" | wc -w)"
else
  echo "lsp: процессов не найдено"
fi
