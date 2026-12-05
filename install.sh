#!/bin/bash
set -euo pipefail
umask 077

[[ $(uname -s) == Darwin ]] || { echo 'This installer requires macOS.' >&2; exit 1; }
project=$(cd "$(dirname "$0")" && pwd -P)
state="$HOME/.local/share/codex-copilot"
label=com.local.codex-copilot
plist="$HOME/Library/LaunchAgents/$label.plist"

if [[ ${1:-} == --verify ]]; then
  shift
  [[ $# -le 1 ]] || { echo 'Usage: bash install.sh --verify [model]' >&2; exit 2; }
  runtime_node=$(/usr/bin/plutil -extract ProgramArguments.0 raw -o - "$plist")
  server=$(/usr/bin/plutil -extract ProgramArguments.1 raw -o - "$plist")
  [[ "$server" == "$state"/releases/*/src/server.mjs ]] || { echo 'Install this version before using --verify.' >&2; exit 1; }
  app=$(dirname "$(dirname "$server")")
  model=${1:-}
  if [[ -z "$model" ]]; then
    model=$("$runtime_node" -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1])).models[0].slug' "$app/models.json")
  fi
  exec "$runtime_node" "$app/scripts/verify.mjs" "$model"
fi

[[ $# == 0 || ( $# == 1 && $1 == --set-token ) ]] || { echo 'Usage: bash install.sh [--set-token | --verify [model]]' >&2; exit 2; }
codex_bin=${CODEX_COPILOT_CODEX_BIN:-$(command -v codex || true)}
if [[ ! -x "$codex_bin" ]]; then
  for candidate in '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex' '/Applications/Codex.app/Contents/Resources/codex'; do
    if [[ -x "$candidate" ]]; then codex_bin=$candidate; break; fi
  done
fi
[[ -x "$codex_bin" ]] || { echo 'Install Codex, or set CODEX_COPILOT_CODEX_BIN to its executable.' >&2; exit 1; }
case $(uname -m) in
  arm64) arch=arm64; digest=fceeebf57c1f4f18aa6aa92114e60e3a55fa8a31210fffac52a2886b24a957c6 ;;
  x86_64) arch=x64; digest=fea7684ed898b204119a840a8283e7062eb61c5a185c1965996d2ebfc36ef666 ;;
  *) echo 'Unsupported Mac architecture.' >&2; exit 1 ;;
esac

mkdir -p "$state/runtimes" "$state/releases"
lock="$state/install.lock"
mkdir "$lock" || { echo "Another install holds $lock" >&2; exit 1; }
trap 'rmdir "$lock"' EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM
version=v24.23.0
runtime="$state/runtimes/node-$version-darwin-$arch"
if [[ ! -x "$runtime/bin/node" || ! -x "$runtime/bin/npm" ]]; then
  work=$(mktemp -d "$state/runtimes/download.XXXXXX")
  trap 'rm -f "$work/node.tar.gz"; rmdir "$work"; rmdir "$lock"' EXIT
  /usr/bin/curl --proto '=https' --fail --silent --show-error --location --retry 2 --max-time 300 \
    "https://nodejs.org/dist/$version/node-$version-darwin-$arch.tar.gz" -o "$work/node.tar.gz"
  (cd "$work" && printf '%s  node.tar.gz\n' "$digest" | /usr/bin/shasum -a 256 -c -)
  /usr/bin/tar -xzf "$work/node.tar.gz" -C "$work"
  mv "$work/node-$version-darwin-$arch" "$runtime"
  rm "$work/node.tar.gz" && rmdir "$work"
  trap 'rmdir "$lock"' EXIT
fi
export PATH="$runtime/bin:$PATH"
release=$(mktemp -d "$state/releases/proxy.XXXXXX")
cp -R "$project/src" "$project/scripts" "$project/package.json" "$project/package-lock.json" "$release/"
(cd "$release" && "$runtime/bin/npm" ci --include=optional --no-audit --no-fund)

token=''
if [[ ${1:-} == --set-token ]] || ! /usr/bin/security find-generic-password -s "$label" -a "$(id -un)" >/dev/null 2>&1; then
  IFS= read -r -s -p 'GitHub Copilot token: ' token </dev/tty
  printf '\n' >&2
  [[ -n "$token" ]] || { echo 'A token is required.' >&2; exit 1; }
fi
printf '%s' "$token" | "$runtime/bin/node" "$release/scripts/install.mjs" "$codex_bin"
