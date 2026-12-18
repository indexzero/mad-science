#!/bin/bash
# Builds the Safari development Web Extension and prints how a person loads it.
#
#   browser-adapters/safari/build.sh [--no-userscripts]
#
#   --no-userscripts  package no user script. Declarative-rule evidence is
#                     collected from a folder built this way (docs/PLAN.md,
#                     section 7).
#
# Safari 18.4 and later add an unpacked extension folder directly as a
# temporary extension, and the installed Safari 27.2 has that control (D-005
# result, section 1). So this script builds the folder and stops: it makes no
# Xcode project, runs no converter, and signs nothing.
#
# In order, it:
#   1. checks the tools and inputs it needs, and exits before it writes
#      anything when one is missing;
#   2. runs  node scripts/assemble.mjs
#      so the folder is never built from a core/dist/bootstrap.json that is
#      older than rules/ and userscripts/, or that was assembled with user
#      scripts off. Assemble puts every rule pack, the allowlist, and the
#      user-script registry through the core's own loaders and writes nothing
#      when it refuses one;
#   3. runs  node browser-adapters/build.mjs --target safari [--no-userscripts]
#   4. runs  node browser-adapters/safari/check.mjs --userscripts packaged|none
#   5. prints the folder and the exact steps in Safari.
#
# It does not build the core. After a change under core/ or userscripts/, run
# pnpm --dir core run build first; assemble refuses a registry that no longer
# matches the built user scripts, and cannot see any other stale core build.
#
# It never starts Safari or any other application, never changes a Safari
# setting, and never adds, enables, or grants anything. Those are the person's
# own clicks. Running it again writes the same bytes in place.
#
# A11Y_SAFARI_APP names the Safari whose version is read. The default is
# /Applications/Safari.app. The application is read, never started.
#
# Exit status: 0 built and checked; 1 assemble, the build, or the static check
# failed; 64 usage error; 66 a build input is missing; 69 a required tool is
# missing.

set -euo pipefail

# die <status> <message>
die() {
  local status="$1"
  shift
  printf 'build-safari: %s\n' "$*" >&2
  exit "$status"
}

# Only shell builtins are used up to the tool checks, so a missing tool is
# reported by name even when PATH holds nothing. With CDPATH set, cd would
# print a directory and corrupt the two paths below.
unset CDPATH
case "$0" in
  */*) here="${0%/*}" ;;
  *) here="." ;;
esac
here="$(cd "$here" && pwd -P)"
repo_root="$(cd "$here/../.." && pwd -P)"

usage='usage: browser-adapters/safari/build.sh [--no-userscripts]'
userscripts=packaged
for argument in "$@"; do
  case "$argument" in
    -h|--help)
      printf '%s\n' "$usage"
      exit 0
      ;;
    --no-userscripts)
      userscripts=none
      ;;
    *)
      printf '%s\n' "$usage" >&2
      exit 64
      ;;
  esac
done

minimum_node=26
payload="browser-adapters/dist/safari"

# --- required tools ------------------------------------------------------------

command -v node >/dev/null 2>&1 \
  || die 69 "node is not on PATH. Install Node $minimum_node or later, then run this again."
node_major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)" \
  || die 69 'node is on PATH but did not run.'
case "$node_major" in
  ''|*[!0-9]*) die 69 "node reported a version this script cannot read: $node_major" ;;
esac
[ "$node_major" -ge "$minimum_node" ] \
  || die 69 "node $node_major is too old. The extension build needs Node $minimum_node or later."

# Safari is read for its version and nothing else. Adding a temporary
# extension from a folder arrived in Safari 18.4.
safari_app="${A11Y_SAFARI_APP:-/Applications/Safari.app}"
safari_plist="$safari_app/Contents/Info.plist"
plutil=/usr/bin/plutil
[ -x "$plutil" ] || die 69 "$plutil is missing. It reads the installed Safari version."
[ -f "$safari_plist" ] || die 69 "Safari is not installed at $safari_app."
safari_version="$("$plutil" -extract CFBundleShortVersionString raw -o - "$safari_plist" 2>/dev/null)" \
  || die 69 "the Safari version cannot be read from $safari_plist."
safari_major="${safari_version%%.*}"
safari_rest="${safari_version#*.}"
if [ "$safari_rest" = "$safari_version" ]; then
  safari_minor=0
else
  safari_minor="${safari_rest%%.*}"
fi
case "$safari_major" in
  ''|*[!0-9]*) die 69 "Safari at $safari_app reports a version this script cannot read: $safari_version" ;;
esac
case "$safari_minor" in
  ''|*[!0-9]*) die 69 "Safari at $safari_app reports a version this script cannot read: $safari_version" ;;
esac
if [ "$safari_major" -lt 18 ] || { [ "$safari_major" -eq 18 ] && [ "$safari_minor" -lt 4 ]; }; then
  die 69 "Safari $safari_version at $safari_app cannot add a temporary extension from a folder. That needs Safari 18.4 or later."
fi

[ -d "$repo_root/browser-adapters/node_modules/esbuild" ] \
  || die 69 'the build dependencies are not installed. Run: pnpm --dir browser-adapters install --frozen-lockfile'

# --- build inputs ----------------------------------------------------------------

# What the core build writes. The bootstrap file is not an input here: this
# script assembles it.
for input in core/dist/fixer.iife.js core/dist/build.json; do
  [ -f "$repo_root/$input" ] \
    || die 66 "$input is missing. Run: pnpm --dir core install --frozen-lockfile && pnpm --dir core run build"
done

# --- assemble, build, then check what was built ----------------------------------

cd "$repo_root"

# A failed step leaves whatever an earlier run built. That folder still loads
# in Safari, so every failure below says what it is.
stale="An older folder may remain at $payload. It is not this build: do not load it, and do not reload it in Safari."

node scripts/assemble.mjs \
  || die 1 "core/dist/bootstrap.json was not assembled; the reason is above. Nothing was built. $stale"

set -- --target safari
userscripts_note='User scripts are packaged; the "userscripts" line above names them. For
declarative-rule evidence, build with --no-userscripts instead.'
if [ "$userscripts" = none ]; then
  set -- "$@" --no-userscripts
  userscripts_note='Built with --no-userscripts: this folder packages no user script. It is the
folder for declarative-rule evidence. Run this script with no argument to
package them again.'
fi

node browser-adapters/build.mjs "$@" \
  || die 1 "the extension build failed. $stale"
node browser-adapters/safari/check.mjs --userscripts "$userscripts" \
  || die 1 "the built folder failed its static check. Do not load $payload in Safari."

extension_name="$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).name' "$payload/manifest.json")" \
  || die 1 "the extension name cannot be read from $payload/manifest.json."

# --- what the person does next ------------------------------------------------------

/bin/cat <<EOF

Built the Safari development extension as an unpacked folder:

  $repo_root/$payload

$userscripts_note

Safari $safari_version at $safari_app was read for its version only. Nothing
was started, added, enabled, or granted. Every step below is your own click.

Do these steps before the harness starts any accessibility activity. Safari
can refuse to add a temporary extension while such software is active.

Load it, once per Safari launch:
  1. Once ever: Safari > Settings > Advanced, check
     "Show features for web developers".
  2. Safari > Settings > Developer, click "Add Temporary Extension…".
  3. Authenticate at the unsigned-extension prompt (password or Touch ID).
  4. Choose the folder above and click "Select". Safari shows the Extensions
     tab with "$extension_name" in the Temporary list.
     If its checkbox is off, select it.
  5. Visit each origin on the "origins" line above. For the fixtures that is
     http://127.0.0.1:41731/ with the fixture server running. Click the
     extension's toolbar button, choose "Always Allow on This Website", and
     reload the page. Never choose "Always Allow on Every Website…".

After a change: if it was under core/ or userscripts/, first run
pnpm --dir core run build. Then run this script again; it assembles the rule
data itself. Then Safari > Settings > Extensions, select the extension, click
"Reload", and reload the page.

Safari removes a temporary extension when it quits, and after 24 hours. Then
repeat steps 2 to 5.

Confirm the handshake:  curl -s http://127.0.0.1:41731/__journal
Revoking, profiles, and what to do when a step fails:
  browser-adapters/safari/README.md
EOF
