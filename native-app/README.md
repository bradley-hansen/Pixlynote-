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
