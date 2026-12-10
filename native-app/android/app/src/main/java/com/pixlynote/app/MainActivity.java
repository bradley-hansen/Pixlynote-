package com.pixlynote.app;

import android.graphics.Bitmap;
import android.graphics.drawable.Animatable;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.animation.AccelerateDecelerateInterpolator;
import android.webkit.MimeTypeMap;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageView;
import androidx.core.content.ContextCompat;
import androidx.core.splashscreen.SplashScreen;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewFeature;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    // Android back button: close the top open Pixlynote dialog first (by pressing its own
    // close/cancel button, so the site's normal cleanup runs). The site is a single page and
    // most screens are overlays, so plain WebView history alone would exit the app.
    private static final String CLOSE_TOP_DIALOG_JS =
        "(function(){try{" +
        "var vis=function(e){if(!e||e.classList.contains('hidden'))return false;var s=getComputedStyle(e);" +
        " if(s.display==='none'||s.visibility==='hidden'||+s.opacity===0)return false;var r=e.getBoundingClientRect();return r.width>0&&r.height>0;};" +
        // 1) the top open dialog: press its own close/cancel button (or tap its backdrop)
        "var c=[].slice.call(document.querySelectorAll('[role=dialog],[aria-modal=true],[id^=modal-]')).filter(function(e){" +
        " if(!vis(e))return false;var s=getComputedStyle(e);return s.position==='fixed'||s.position==='absolute';});" +
        "if(c.length){" +
        " var z=function(e){var v=parseInt(getComputedStyle(e).zIndex,10);return isNaN(v)?0:v;};" +
        " c.sort(function(a,b){return z(b)-z(a)||(a.compareDocumentPosition(b)&4?1:-1);});" +
        " var top=c[0];" +
        " var btns=[].slice.call(top.querySelectorAll('button,[role=button],a')).filter(vis);" +
        " var re=/^(close|cancel|back|dismiss|done|not now|×|✕|✖|x)$/i;" +
        " var hit=btns.find(function(b){var l=(b.getAttribute('aria-label')||'').trim();var t=(b.textContent||'').trim();" +
        "  return re.test(l)||/close|dismiss/i.test(l)||re.test(t);})||" +
        "  btns.find(function(b){return /close|cancel|dismiss/i.test((b.id||'')+' '+(typeof b.className==='string'?b.className:''));});" +
        " if(hit){hit.click();return 'closed';}" +
        " if(top.getAttribute('onclick')){top.dispatchEvent(new MouseEvent('click',{bubbles:true}));if(!vis(top))return 'closed';}" +
        "}" +
        // 2) open drawers/sheets: tap their backdrop (the site closes them on backdrop tap)
        "var bd=['note-composer-sheet-backdrop','pixai-backdrop','notifications-backdrop','profile-drawer-backdrop'];" +
        "for(var i=0;i<bd.length;i++){var b=document.getElementById(bd[i]);if(vis(b)){b.click();return 'closed';}}" +
        // 3) screen-level Back buttons the site already shows (Back to Welcome, profile back, DM threads back...)
        "var ids=['btn-photo-review-back','btn-dm-back-threads','btn-back-from-user-profile','btn-ac-back','btn-forgot-back','btn-signup-back-step1','btn-auth-back-to-splash'];" +
        "for(var j=0;j<ids.length;j++){var e=document.getElementById(ids[j]);if(vis(e)){e.click();return 'closed';}}" +
        "var a=[].slice.call(document.querySelectorAll('[aria-label=Back]')).filter(vis);if(a.length){a[0].click();return 'closed';}" +
        "return 'none';}catch(err){return 'none';}})()";

    // ---- Boot screen -------------------------------------------------------------------------------------------
    // The system splash is only the brand color (no logo, no black) and goes away with the first frame. That frame already
    // contains this overlay: the violet-pink-cyan Pixlynote gradient with the shutter logo opening (about 0.7 s) and then
    // breathing gently. It covers the WebView until the page has really started (window.pixlyNative exists, or the page
    // finished loading and had 1.5 s to show it), never shorter than 0.8 s so the animation can finish, never longer than 6 s
    // (a slow or failing connection must not trap you behind it), then fades out in 0.24 s. It never delays loading:
    // the WebView loads underneath from the first moment.
    private static final long BOOT_MIN_MS = 800;
    private static final long BOOT_PAGE_GRACE_MS = 1500;
    private static final long BOOT_MAX_MS = 6000;
    private static final long BOOT_FADE_MS = 240;
    private static final long BOOT_POLL_MS = 120;
    private static final String PAGE_READY_JS = "(function(){try{return !!(window.pixlyNative&&document.readyState!=='loading');}catch(e){return false;}})()";
    private final Handler bootHandler = new Handler(Looper.getMainLooper());
    private FrameLayout bootOverlay;
    private ImageView bootLogo;
    private long bootStartedAt;
    private long pageLoadedAt;
    private boolean bootDone;
    private boolean webAuthSupported;
    private android.animation.ObjectAnimator bootBreath;

    private final Runnable bootPoll = new Runnable() {
        @Override
        public void run() {
            if (bootDone) return;
            final long now = SystemClock.uptimeMillis();
            final long age = now - bootStartedAt;
            if (age >= BOOT_MAX_MS) { hideBoot(); return; }
            if (age >= BOOT_MIN_MS) {
                if (pageLoadedAt > 0 && now - pageLoadedAt >= BOOT_PAGE_GRACE_MS) { hideBoot(); return; }
                try {
                    final WebView wv = getBridge() != null ? getBridge().getWebView() : null;
                    if (wv != null) {
                        injectWebAuthFlag(wv);
                        wv.evaluateJavascript(PAGE_READY_JS, result -> { if ("true".equals(result)) hideBoot(); });
                    }
                } catch (Exception ignored) { }
            }
            bootHandler.postDelayed(this, BOOT_POLL_MS);
        }
    };

    private void showBoot() {
        bootStartedAt = SystemClock.uptimeMillis();
        bootOverlay = new FrameLayout(this);
        GradientDrawable bg = new GradientDrawable(GradientDrawable.Orientation.TL_BR, new int[] {
            ContextCompat.getColor(this, R.color.pixly_boot_start),
            ContextCompat.getColor(this, R.color.pixly_boot_mid),
            ContextCompat.getColor(this, R.color.pixly_boot_end)
        });
        bootOverlay.setBackground(bg);
        bootOverlay.setClickable(true); // eat touches while it is up
        bootOverlay.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        bootLogo = new ImageView(this);
        bootLogo.setImageResource(R.drawable.pixly_boot_logo_avd);
        final int size = Math.round(190 * getResources().getDisplayMetrics().density);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(size, size, Gravity.CENTER);
        bootOverlay.addView(bootLogo, lp);
        addContentView(bootOverlay, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        bootOverlay.post(() -> {
            if (bootDone || bootLogo == null) return;
            Object d = bootLogo.getDrawable();
            if (d instanceof Animatable) ((Animatable) d).start();
            // After the opening, a very small breathing motion while we wait.
            bootBreath = android.animation.ObjectAnimator.ofPropertyValuesHolder(bootLogo,
                android.animation.PropertyValuesHolder.ofFloat(View.SCALE_X, 1f, 1.045f),
                android.animation.PropertyValuesHolder.ofFloat(View.SCALE_Y, 1f, 1.045f));
            bootBreath.setStartDelay(800);
            bootBreath.setDuration(900);
            bootBreath.setRepeatCount(android.animation.ObjectAnimator.INFINITE);
            bootBreath.setRepeatMode(android.animation.ObjectAnimator.REVERSE);
            bootBreath.setInterpolator(new AccelerateDecelerateInterpolator());
            bootBreath.start();
        });
        try {
            getBridge().addWebViewListener(new WebViewListener() {
                @Override
                public void onPageLoaded(WebView webView) {
                    // The tiny real-HTTPS shell page finishing is not the app being ready: keep the boot screen until the swap.
                    if (pageLoadedAt == 0 && !isShellUrl(webView.getUrl())) pageLoadedAt = SystemClock.uptimeMillis();
                    injectWebAuthFlag(webView);
                }
                @Override
                public void onReceivedError(WebView webView) { if (pageLoadedAt == 0) pageLoadedAt = SystemClock.uptimeMillis(); }
            });
        } catch (Exception ignored) { }
        bootHandler.postDelayed(bootPoll, BOOT_POLL_MS);
    }

    private void hideBoot() {
        if (bootDone) return;
        bootDone = true;
        bootHandler.removeCallbacks(bootPoll);
        final FrameLayout overlay = bootOverlay;
        if (overlay == null) return;
        overlay.animate().alpha(0f).setDuration(BOOT_FADE_MS).withEndAction(() -> {
            if (bootBreath != null) bootBreath.cancel();
            if (bootLogo != null && bootLogo.getDrawable() instanceof Animatable) ((Animatable) bootLogo.getDrawable()).stop();
            ViewGroup parent = (ViewGroup) overlay.getParent();
            if (parent != null) parent.removeView(overlay);
            bootOverlay = null; bootLogo = null;
        }).start();
    }


    // ---- Preview "shell" mode (passkeys) ---------------------------------------------------------------------------
    // Preview builds bundle the branch's site. Serving it through Capacitor's local server gives the page NO TLS
    // certificate, so Chromium blocks WebAuthn ("not supported on sites with TLS certificate errors"). In shell mode
    // (capacitor.config server.appStartPath contains pixly_shell) the WebView first loads a tiny REAL page over HTTPS
    // (https://pixlynote.com/robots.txt, real certificate); then pixly-shell.js swaps the bundled site into that same
    // document. /__pixly_app__/* is answered from the APK's bundled site (offline fallback too). The store build
    // (server.url = live site, no appStartPath) never uses any of this.
    private static final String SHELL_MARK = "pixly_shell=1";
    private static final String SHELL_APP_HOST = "pixlynote.com";
    private static final String BUNDLED_PREFIX = "/__pixly_app__/";
    private static final String BUNDLED_INDEX_URL = "https://pixlynote.com/__pixly_app__/index.html";

    private static boolean isShellUrl(String url) {
        return url != null && url.startsWith("https://" + SHELL_APP_HOST + "/") && url.contains(SHELL_MARK);
    }

    private String readAsset(String name) {
        try (InputStream in = getAssets().open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString("UTF-8");
        } catch (IOException e) {
            return null;
        }
    }

    private WebResourceResponse bundledResponse(Uri uri) {
        String rel = uri.getPath() == null ? "" : uri.getPath().substring(BUNDLED_PREFIX.length());
        if (rel.isEmpty()) rel = "index.html";
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        if (rel.contains("..")) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
        }
        try {
            InputStream in = getAssets().open("public/" + rel);
            String ext = MimeTypeMap.getFileExtensionFromUrl(rel);
            String mime = ext == null ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase());
            if (mime == null) mime = rel.endsWith(".html") ? "text/html" : "application/octet-stream";
            return new WebResourceResponse(mime, mime.startsWith("text/") ? "utf-8" : null, 200, "OK", headers, in);
        } catch (IOException e) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
        }
    }

    // ---- Picked / captured photos (Camera plugin) in shell mode ------------------------------------------------------
    // The page runs at https://pixlynote.com, but Capacitor's own app origin is https://localhost, so the Camera plugin
    // returns webPath = https://localhost/_capacitor_file_/... . Reading that from the page (fetch) is a cross-origin
    // request and Capacitor's file route sends no Access-Control-Allow-Origin, so Chromium rejected it and a picked photo
    // never reached the post composer. Grant exactly the page's own origin, on exactly that route, nothing else.
    static final String FILE_ROUTE_APP_HOST = "localhost";
    static final String FILE_ROUTE_PATH = "/_capacitor_file_/";
    static final String FILE_ROUTE_CORS_ORIGIN = "https://" + SHELL_APP_HOST;

    /** True for https://localhost/_capacitor_file_/... (Capacitor's local file proxy route). */
    static boolean isFileRoute(String scheme, String host, String path) {
        return "https".equalsIgnoreCase(scheme) && FILE_ROUTE_APP_HOST.equalsIgnoreCase(host)
            && path != null && path.startsWith(FILE_ROUTE_PATH);
    }

    /** Adds the CORS grant for the page origin to a file-route response; every other response is returned untouched. */
    static WebResourceResponse withFileRouteCors(Uri u, WebResourceResponse r) {
        if (r == null || u == null || !isFileRoute(u.getScheme(), u.getHost(), u.getPath())) return r;
        Map<String, String> h = new HashMap<>();
        if (r.getResponseHeaders() != null) h.putAll(r.getResponseHeaders());
        h.put("Access-Control-Allow-Origin", FILE_ROUTE_CORS_ORIGIN);
        h.put("Vary", "Origin");
        r.setResponseHeaders(h);
        return r;
    }

    private final class ShellWebViewClient extends BridgeWebViewClient {
        ShellWebViewClient(Bridge bridge) { super(bridge); }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri u = request.getUrl();
            if (u != null && SHELL_APP_HOST.equalsIgnoreCase(u.getHost()) && u.getPath() != null && u.getPath().startsWith(BUNDLED_PREFIX)) {
                return bundledResponse(u);
            }
            return withFileRouteCors(u, super.shouldInterceptRequest(view, request));
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            super.onPageFinished(view, url);
            if (isShellUrl(url)) {
                String js = readAsset("pixly-shell.js");
                if (js != null) view.evaluateJavascript(js, null);
                else view.loadUrl(BUNDLED_INDEX_URL);
            }
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            super.onReceivedError(view, request, error);
            // Offline or the shell page unreachable: open the bundled copy straight away (no real TLS there).
            if (request.isForMainFrame() && isShellUrl(request.getUrl().toString())) view.loadUrl(BUNDLED_INDEX_URL);
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
            super.onReceivedHttpError(view, request, errorResponse);
            if (request.isForMainFrame() && isShellUrl(request.getUrl().toString())) view.loadUrl(BUNDLED_INDEX_URL);
        }
    }

    private void injectWebAuthFlag(WebView wv) {
        if (wv == null) return;
        try {
            wv.evaluateJavascript(
                "window.__pixlyWebAuthenticationSupported=" + (webAuthSupported ? "true" : "false") + ";",
                null);
        } catch (Exception ignored) { }
    }

    @Override
    public void onDestroy() {
        bootDone = true;
        bootHandler.removeCallbacks(bootPoll);
        super.onDestroy();
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Must run before super.onCreate: swaps the launch theme for the app theme and fades the system splash into the overlay.
        SplashScreen splash = SplashScreen.installSplashScreen(this);
        // Google sign-in fallback through the phone's browser (see PixlyGoogleBrowserPlugin).
        registerPlugin(PixlyGoogleBrowserPlugin.class);
        // Native Google sign-in screen when Credential Manager fails with [16] (see PixlyGoogleNativePlugin).
        registerPlugin(PixlyGoogleNativePlugin.class);
        // Google Play Billing for the Plus / Business Plus subscriptions (see PixlyBillingPlugin). App only; the website keeps Stripe.
        registerPlugin(PixlyBillingPlugin.class);
        splash.setOnExitAnimationListener(view -> view.getView().animate().alpha(0f).setDuration(160).withEndAction(view::remove).start());
        super.onCreate(savedInstanceState);
        showBoot();
        EdgeToEdge.enable(this);

        WebView webView = getBridge().getWebView();
        // Passkeys (WebAuthn) inside the app's WebView. Only works once pixlynote.com publishes
        // /.well-known/assetlinks.json for this app and the Worker accepts the app origin.
        // The page reads window.__pixlyWebAuthenticationSupported to show a real on-screen diagnostic.
        webAuthSupported = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION);
        if (webAuthSupported) {
            WebSettingsCompat.setWebAuthenticationSupport(
                webView.getSettings(), WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP);
        }
        injectWebAuthFlag(webView);

        String startPath = getBridge().getConfig().getStartPath();
        if (startPath != null && startPath.contains(SHELL_MARK)) {
            getBridge().setWebViewClient(new ShellWebViewClient(getBridge()));
        }

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                final WebView wv = getBridge().getWebView();
                wv.evaluateJavascript(CLOSE_TOP_DIALOG_JS, result -> {
                    if (result != null && result.contains("closed")) return;
                    if (wv.canGoBack()) {
                        wv.goBack();
                    } else {
                        // Like other Android apps: leave to the home screen, keep the session.
                        moveTaskToBack(true);
                    }
                });
            }
        });
    }
}
