#!/bin/sh
set -eu

version=$(cat "$(dirname "$0")/../.nvmrc")
nvm_dir=${NVM_DIR:-${HOME:+$HOME/.nvm}}

if [ -n "$nvm_dir" ]; then
    pinned_bin="$nvm_dir/versions/node/v$version/bin"
    if [ -x "$pinned_bin/node" ]; then
        PATH="$pinned_bin:$PATH"
        export PATH
    fi
fi

if ! command -v node >/dev/null 2>&1; then
    printf 'Install Node %s or newer. With nvm, run nvm install from this checkout.\n' "$version" >&2
    exit 1
fi

current=$(node --version 2>/dev/null) || current=unknown
if ! awk -v actual="${current#v}" -v required="$version" 'BEGIN {
    if (actual !~ /^[0-9]+\.[0-9]+\.[0-9]+$/) exit 1
    split(actual, a, ".")
    split(required, r, ".")
    for (i = 1; i <= 3; i++) {
        if (a[i] + 0 > r[i] + 0) exit 0
        if (a[i] + 0 < r[i] + 0) exit 1
    }
}' </dev/null; then
    printf 'Use Node %s or newer. Found %s. With nvm, run nvm install from this checkout.\n' "$version" "$current" >&2
    exit 1
fi

exec node "$@"
