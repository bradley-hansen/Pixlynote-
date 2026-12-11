#!/usr/bin/env bash
# Build a PREVIEW Android app that runs this branch's website files (index.html etc.) bundled inside the APK,
# served at https://pixlynote.com inside the app (Capacitor server.hostname), so the Worker CORS list, passkey
# RP ID and Firebase settings all still match. The live site is never touched.
#
# The normal (store) config in capacitor.config.json loads the live https://pixlynote.com instead; this script
# swaps in the preview config only for the build and always restores it afterwards.
#
# Usage: native-app/scripts/build-preview.sh <stage-name> [--release]
#   Output: /workspace/pixlynote/android-release/preview-<stage-name>/
set -euo pipefail
STAGE="${1:?stage name, e.g. push}"
WANT_RELEASE="${2:-}"
APP="$(cd "$(dirname "$0")/.." && pwd)"
REPO="$(cd "$APP/.." && pwd)"
OUT="/workspace/pixlynote/android-release/preview-$STAGE"
ENV_SH="/workspace/pixlynote/android-notes/env.sh"
[ -f "$ENV_SH" ] && source "$ENV_SH"
cd "$APP"
[ -f android/app/google-services.json ] || cp /workspace/pixlynote/android-release/google-services.json android/app/google-services.json

BACKUP="$(mktemp)"
cp capacitor.config.json "$BACKUP"
restore() {
  cp "$BACKUP" capacitor.config.json
  rm -f "$BACKUP"
  rm -rf "$APP/www-preview"
  (cd "$APP" && npx cap copy android >/dev/null 2>&1) || true
}
trap restore EXIT

rm -rf www-preview && mkdir -p www-preview
for f in index.html privacy.html terms.html child-safety.html robots.txt pixlynote_icon.png pixlynote_splash.jpg digital_asset_pro_avatar.png digital_asset_pro_emblem.png; do
  [ -f "$REPO/$f" ] && cp "$REPO/$f" www-preview/
done
for d in assets privacy terms child-safety; do
  [ -d "$REPO/$d" ] && cp -r "$REPO/$d" www-preview/
done
cp www/offline.html www-preview/ 2>/dev/null || true

COMMIT="$(git -C "$REPO" rev-parse --short HEAD)"
DIRTY="$(git -C "$REPO" status --porcelain -- index.html native-app | { grep -v "^??" || true; } | wc -l)"
python3 - "$STAGE" "$COMMIT" <<'PY'
import json, sys
stage, commit = sys.argv[1], sys.argv[2]
c = json.load(open('capacitor.config.json'))
c['webDir'] = 'www-preview'
srv = c.get('server', {})
import os
if os.environ.get('PIXLY_PREVIEW_MODE', 'shell') == 'local':
    # Legacy: bundled site served by Capacitor's local server (no TLS certificate: WebAuthn/passkeys are blocked).
    srv.pop('url', None); srv.pop('errorPath', None)
    srv['hostname'] = 'pixlynote.com'
    srv['androidScheme'] = 'https'
else:
    # Shell mode (default): the WebView loads a tiny REAL https://pixlynote.com page (real TLS, so passkeys work) and
    # pixly-shell.js swaps the bundled site into that document. See MainActivity (ShellWebViewClient).
    srv['url'] = 'https://pixlynote.com/'
    srv['appStartPath'] = 'robots.txt?pixly_shell=1'
    srv.pop('errorPath', None)
    srv.pop('hostname', None); srv.pop('androidScheme', None)
c['server'] = srv
c.setdefault('android', {})['appendUserAgent'] = 'PixlynoteAndroid/0.1 PixlynotePreview/' + stage + '-' + commit
json.dump(c, open('capacitor.config.json', 'w'), indent=2)
PY
npx cap sync android

mkdir -p "$OUT"
LOG="$OUT/gradle-$(date +%Y%m%d-%H%M%S).log"
TASKS="assembleDebug"
[ "$WANT_RELEASE" = "--release" ] && TASKS="assembleDebug assembleRelease"
(cd android && ./gradlew $TASKS --no-daemon) > "$LOG" 2>&1 || { echo "gradle failed, see $LOG"; tail -40 "$LOG"; exit 1; }

cp android/app/build/outputs/apk/debug/app-debug.apk "$OUT/pixlynote-preview-$STAGE-debug.apk"
if [ "$WANT_RELEASE" = "--release" ]; then
  cp android/app/build/outputs/apk/release/app-release.apk "$OUT/pixlynote-preview-$STAGE-release.apk"
fi
{
  echo "stage: $STAGE"
  echo "commit: $COMMIT (uncommitted tracked changes in index.html/native-app: $DIRTY)"
  echo "built: $(date '+%Y-%m-%d %H:%M %Z')"
  echo "mode: ${PIXLY_PREVIEW_MODE:-shell} (shell = real-TLS shell page + bundled branch site swapped in; local = Capacitor local server)"
} > "$OUT/BUILD-INFO.txt"
(cd "$OUT" && sha256sum *.apk > SHA256SUMS && cat SHA256SUMS)
