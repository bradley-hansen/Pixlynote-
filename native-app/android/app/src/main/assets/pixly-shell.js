// Pixlynote preview app: replace the tiny real-HTTPS shell page (https://pixlynote.com/robots.txt) with the bundled
// copy of the site, in the SAME document. The document was committed from a real network response with a real TLS
// certificate, so Chromium allows WebAuthn (passkeys). Capacitor's local server answers with no certificate at all,
// which Chromium reports as "WebAuthn is not supported on sites with TLS certificate errors".
// MainActivity serves /__pixly_app__/* from the APK's bundled site (android/app/src/main/assets/public).
(function () {
  try {
    if (window.__pixlyShellDone) return;
    window.__pixlyShellDone = true;
    var x = new XMLHttpRequest();
    x.open('GET', '/__pixly_app__/index.html', false); // local, answered from the APK: instant
    x.send();
    if (x.status !== 200 || !x.responseText || x.responseText.indexOf('<html') < 0) throw new Error('bundled page missing');
    history.replaceState(null, '', '/');
    document.open();
    document.write(x.responseText);
    document.close();
  } catch (e) {
    // Never leave a blank screen: use the bundled page directly (works offline; passkeys unavailable there).
    try { location.replace('/__pixly_app__/index.html'); } catch (e2) {}
  }
})();
