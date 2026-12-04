package com.pixlynote.app;

import android.graphics.drawable.Animatable;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.animation.AccelerateDecelerateInterpolator;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageView;
import androidx.core.content.ContextCompat;
import androidx.core.splashscreen.SplashScreen;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.BridgeActivity;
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
                    if (pageLoadedAt == 0) pageLoadedAt = SystemClock.uptimeMillis();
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
