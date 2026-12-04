# Passkeys in the Android app: Digital Asset Links (PREVIEW, not live until Bradley says go)

## Why "Passkey login was canceled." appeared at once
The app shows the website in an Android WebView. WebAuthn there goes through Android Credential Manager
(`WebSettingsCompat.setWebAuthenticationSupport(..., WEB_AUTHENTICATION_SUPPORT_FOR_APP)` in MainActivity,
androidx.webkit 1.17.1, needs Android System WebView 128+). Android only lets an app use passkeys for a site's RP ID if the
site publishes `https://pixlynote.com/.well-known/assetlinks.json` naming that app and its signing certificate with the
relation `delegate_permission/common.get_login_creds`. That file returned 404, so Android refused immediately and the browser
API reported `NotAllowedError`, which the page words as "canceled". Chrome works because it is a browser, not an app.

## Already right (checked in code)
- RP ID `pixlynote.com` (Worker `pkRp`: `PASSKEY_RP_ID` default), allowed origins `https://pixlynote.com`, `https://www.pixlynote.com`.
- WebView origin is `https://pixlynote.com` in both the store build (loads the live site) and preview builds (local assets served at
  the same host name). WebView passkeys keep the page origin, so the Worker needs no Android-specific origin.

## Files in this branch (preview)
- `.well-known/assetlinks.json`: package `com.pixlynote.app`, relations `get_login_creds` + `handle_all_urls`, SHA-256:
  - upload key cert: `94:A1:77:E1:56:1A:45:BD:DA:FC:FB:F7:CC:A4:27:88:ED:4F:95:01:31:09:A5:49:0A:03:B0:DA:54:E8:75:28`
    (SHA-1 `3F:D6:B1:1A:6B:13:C7:64:50:82:7C:B6:AC:73:43:F6:1C:4F:04:35`)
  - debug cert (the sideload debug APK): `A2:3E:45:47:31:52:AA:55:4C:12:24:D4:8C:57:E5:47:29:1E:3B:6E:F6:2A:26:DB:EA:84:E4:B3:35:D0:D5:B0`
    (SHA-1 `35:A1:C9:86:86:55:7C:55:F3:34:EF:34:8E:BC:36:87:DC:F2:E2:14`)
  Both match what `apksigner verify --print-certs` reports for preview-splash debug and release APKs.
- `_config.yml`: `include: [.well-known]`. The site is published by GitHub Pages' Jekyll build (the site's `.md` pages are rendered), and
  Jekyll skips dot-folders unless included. We did NOT add `.nojekyll`: that would switch Jekyll off and change how the `.md` pages are served.
  GitHub Pages serves `.json` as `application/json`.
- App: a `NotAllowedError` within 1.5 s now says "Passkeys aren't working in the app yet. Log in with your password or Google instead." (app only, logged).

## On go-live (needs Bradley's Go; this is a normal push to main of two files)
1. Merge/push `.well-known/assetlinks.json` and `_config.yml` to main (GitHub Pages rebuilds, usually 1-2 min).
2. Check: `curl -sI https://pixlynote.com/.well-known/assetlinks.json` is 200, `content-type: application/json`, no redirect.
   Google's checker: `https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://pixlynote.com&relation=delegate_permission/common.get_login_creds`
   must list `com.pixlynote.app` with the fingerprints.
3. On the Pixel: Android caches the verification. Force-stop and reopen the app, or wait; if it still refuses, clear the app's storage / reinstall once.
   Try "Log in with a passkey" in the app (username filled in). A passkey saved from Chrome on the same Google account/password manager appears.
4. Check the live site still renders (home page, privacy, terms, a `.md` page such as /COVERAGE.html) because `_config.yml` is a new file.

## After Play App Signing is known
Play Console > Test and release > App integrity > App signing: copy "App signing key certificate" SHA-256 (it differs from the upload key).
Add it as a third entry in `sha256_cert_fingerprints` (keep upload + debug). Then repeat go-live steps 1-3. Until then, the Play-installed app will
show the "Passkeys aren't working in the app yet" message; sideloaded debug/upload-signed APKs work as soon as step 1 is live.
Do not remove the debug fingerprint if debug sideloads are still used.

## Not verifiable here
Credential Manager's real passkey sheet and the Asset Links check happen on the phone; the assetlinks file cannot be live-checked until it is published.

In the Android app, a failed passkey sign-in (or add) shows the real error `name` and `message` on the login
screen, plus whether the WebView reported `WEB_AUTHENTICATION` support (`yes` / `no` / `unknown`). MainActivity
sets `window.__pixlyWebAuthenticationSupported` when it enables (or cannot enable) WebAuthn. The website wording
is unchanged.
