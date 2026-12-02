package com.pixlynote.app;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.BridgeActivity;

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

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        WebView webView = getBridge().getWebView();
        // Passkeys (WebAuthn) inside the app's WebView. Only works once pixlynote.com publishes
        // /.well-known/assetlinks.json for this app and the Worker accepts the app origin.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION)) {
            WebSettingsCompat.setWebAuthenticationSupport(
                webView.getSettings(), WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP);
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
