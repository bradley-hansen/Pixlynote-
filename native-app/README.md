# Pixlynote Android (first preview)

Capacitor 9 shell that opens https://pixlynote.com inside an Android WebView (the "mirror" plan
agreed 2026-11-25). Nothing here is part of the website; GitHub Pages serves `main`, and this folder
only lives on the `android-capacitor-preview` branch.

Build a debug APK (needs JDK 21 + Android SDK, see /workspace/pixlynote/android-notes/env.sh on the box):

    npm install
    npx cap sync android
    cd android && ./gradlew assembleDebug   # -> android/app/build/outputs/apk/debug/app-debug.apk

What the shell adds on top of the site:
- `capacitor.config.json`: server.url https://pixlynote.com, navigation limited to pixlynote.com and Stripe
  checkout/billing, `www/offline.html` shown when the site can't load.
- `MainActivity.java`: Android back button closes the open dialog/drawer or presses the site's own Back
  button; with nothing open the app goes to the background. WebView passkey support switched on (needs
  assetlinks.json + Worker origin, see notes).
- Camera permission (asked only when the site's camera input is used), icon and splash.

## Native pieces (branch feat/android-native, preview only)

- Plugins: @capacitor/push-notifications 9.0.2 (FCM), @capacitor/camera 9.0.0, @capgo/capacitor-social-login 9.0.0 (Google only; Facebook/Apple/Twitter SDKs excluded in android/gradle.properties).
- `android/app/google-services.json` comes from Firebase app 1:323043964005:android:2ec475d9da9425d7f9428c (gitignored; copy kept in /workspace/pixlynote/android-release/google-services.json).
- Web side: three `pixlyNative` script blocks at the end of index.html. They do nothing unless `window.Capacitor` reports the Android app.
- Preview APKs: `scripts/build-preview.sh <stage> [--release]` bundles this branch's site into the APK (served as https://pixlynote.com inside the app) and restores the live-site config afterwards. Output: /workspace/pixlynote/android-release/preview-<stage>/.
- Push sender: not built. See docs/PUSH-SENDER-DESIGN.md.

## Push sender (preview, not deployed)

See `docs/PUSH-SENDER-DESIGN.md`. Worker route `POST /push/notify` is built from the live Worker by `tools/push/build_from_live.py`; the page calls it after a like, comment, connection request or DM is written. Nothing is live until Bradley says Go.
