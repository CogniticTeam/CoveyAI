#!/bin/sh
# Opens this checkout's Covey with a data folder of its own, so that trying it leaves the everyday Covey untouched.
# Both can be open at the same time. To forget everything: quit it, then delete ~/covey-projects-trial.
set -e
root=$(cd "$(dirname "$0")/.." && pwd)
trial="$HOME/covey-projects-trial"
electron="$root/node_modules/electron/cli.js"
[ -f "$electron" ] || electron="$root/../../../node_modules/electron/cli.js"
mkdir -p "$trial"
node "$root/scripts/ensure-frontend-build.mjs"
TORA_HOME="$trial/data" exec node "$electron" "$root/packages/desktop" --user-data-dir="$trial/app"
