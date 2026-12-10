package com.pixlynote.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.util.TypedValue;
import android.view.Gravity;
import android.widget.TextView;
import java.util.concurrent.atomic.AtomicBoolean;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Google sign-in fallback for when Android's Credential Manager refuses (for example "[16] Account reauth failed").
 *
 * open(): opens https://pixlynote.com/app-google.html in the phone's browser. That page signs in with Google the same
 * way the website does and hands the Google ID token back to this app with a package-pinned intent
 * (com.pixlynote.app://google-auth?...; only this app can receive it). The page JS then signs in to Firebase with
 * signInWithCredential, so it is the same Pixlynote account as before.
 *
 * signing(): says whether the certificate this install is signed with is one of the SHA-1s registered for the app in
 * Firebase (yes/no only; the fingerprints themselves are never shown). Only the SHA-256 of each registered SHA-1 hex
 * string is kept here.
 */
@CapacitorPlugin(name = "PixlyGoogleBrowser")
public class PixlyGoogleBrowserPlugin extends Plugin {

    static final String BRIDGE_ORIGIN = "https://pixlynote.com";
    static final String BRIDGE_PATH = "/app-google.html";

    // SHA-256(uppercase hex SHA-1, no colons) of the SHA-1s registered in Firebase for com.pixlynote.app
    // (debug key, upload key, Play classical app-signing key, Play post-quantum key). Fingerprints are not stored.
    static final Set<String> REGISTERED_SHA1_HASHES = new HashSet<>(Arrays.asList(
        "d26e689b518ea5836ad8f401425b855c9bb5585cbef23065a506409f5d840394",
        "8fb0637fd82a7d2cc1bb4591ad73140e9ccb678f7e6b0d77f1181c22b49df798",
        "c16f20731e80a23aebab78f89ceda518cc7fbca5d49d113cf9b94a643760c1d5",
        "05597546e62c300e87b597f87fb4f481c25eedeaf362223b06aca8d0af7213ee"
    ));

    /** Only the bridge page, over https on pixlynote.com, with a state parameter and nothing else odd. */
    static boolean isAllowedBridgeUrl(String url) {
        if (url == null || url.length() > 600) return false;
        String prefix = BRIDGE_ORIGIN + BRIDGE_PATH + "?";
        if (!url.startsWith(prefix)) return false;
        String query = url.substring(prefix.length());
        if (query.contains("#") || query.contains("@") || query.contains("\\")) return false;
        return query.matches("state=[A-Za-z0-9_-]{16,64}(&mode=(signin|link))?");
    }

    static String sha256Hex(String s) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] d = md.digest(s.getBytes(StandardCharsets.US_ASCII));
            StringBuilder sb = new StringBuilder();
            for (byte b : d) sb.append(String.format(Locale.US, "%02x", b & 0xff));
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    static String sha1HexUpper(byte[] cert) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-1");
            byte[] d = md.digest(cert);
            StringBuilder sb = new StringBuilder();
            for (byte b : d) sb.append(String.format(Locale.US, "%02X", b & 0xff));
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    static boolean isRegisteredSha1(String sha1HexUpper) {
        return sha1HexUpper != null && !sha1HexUpper.isEmpty() && REGISTERED_SHA1_HASHES.contains(sha256Hex(sha1HexUpper));
    }

    /** Last 4 hex chars of a SHA-1, for a phone dialog that can be matched to Play Console without a full fingerprint. */
    static String sha1Suffix(String sha1HexUpper) {
        if (sha1HexUpper == null || sha1HexUpper.length() < 4) return "";
        return sha1HexUpper.substring(sha1HexUpper.length() - 4);
    }

    @PluginMethod
    public void open(PluginCall call) {
        String url = call.getString("url");
        if (!isAllowedBridgeUrl(url)) {
            call.reject("Not the Pixlynote Google page.", "bad_url");
            return;
        }
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            i.addCategory(Intent.CATEGORY_BROWSABLE);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(i);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("No browser on this phone.", "no_browser");
        } catch (Exception e) {
            call.reject("Could not open the browser.", "open_failed");
        }
    }


    /**
     * Shows a blocking dialog with the native Google failure codes. Stays until OK, then the page
     * opens the browser fallback. A toast is too brief: the browser covers it in a fraction of a second.
     */
    @PluginMethod
    public void confirm(PluginCall call) {
        String title = call.getString("title");
        if (title == null || title.isEmpty()) title = "Google sign-in";
        if (title.length() > 80) title = title.substring(0, 80);
        String message = call.getString("message");
        if (message == null) message = "";
        // No emails/tokens should be in this string; cap it anyway.
        if (message.length() > 400) message = message.substring(0, 400);
        final Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        final String dialogTitle = title;
        final String dialogMessage = message;
        final AtomicBoolean settled = new AtomicBoolean(false);
        final Runnable done = () -> {
            if (settled.compareAndSet(false, true)) call.resolve();
        };
        activity.runOnUiThread(() -> {
            try {
                TextView tv = new TextView(activity);
                tv.setText(dialogMessage);
                tv.setTextIsSelectable(true);
                tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
                tv.setGravity(Gravity.START);
                float d = activity.getResources().getDisplayMetrics().density;
                int p = Math.round(20 * d);
                tv.setPadding(p, p, p, Math.round(8 * d));
                new AlertDialog.Builder(activity)
                    .setTitle(dialogTitle)
                    .setView(tv)
                    .setCancelable(false)
                    .setPositiveButton("OK", (dlog, which) -> done.run())
                    .setOnDismissListener(dlog -> done.run())
                    .show();
            } catch (Exception e) {
                done.run();
            }
        });
    }

    @PluginMethod
    public void signing(PluginCall call) {
        JSObject out = new JSObject();
        try {
            Set<String> sha1s = new LinkedHashSet<>();
            PackageManager pm = getContext().getPackageManager();
            String pkg = getContext().getPackageName();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageInfo info = pm.getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES);
                if (info.signingInfo != null) {
                    Signature[] cur = info.signingInfo.getApkContentsSigners();
                    if (cur != null) for (Signature s : cur) sha1s.add(sha1HexUpper(s.toByteArray()));
                    Signature[] hist = info.signingInfo.getSigningCertificateHistory();
                    if (hist != null) for (Signature s : hist) sha1s.add(sha1HexUpper(s.toByteArray()));
                }
            } else {
                @SuppressWarnings("deprecation")
                PackageInfo info = pm.getPackageInfo(pkg, PackageManager.GET_SIGNATURES);
                if (info.signatures != null) for (Signature s : info.signatures) sha1s.add(sha1HexUpper(s.toByteArray()));
            }
            int registered = 0;
            JSArray details = new JSArray();
            StringBuilder detailText = new StringBuilder();
            for (String s : sha1s) {
                boolean ok = isRegisteredSha1(s);
                if (ok) registered++;
                String suf = sha1Suffix(s);
                JSObject row = new JSObject();
                row.put("suffix", suf);
                row.put("registered", ok);
                details.put(row);
                if (detailText.length() > 0) detailText.append(", ");
                detailText.append(suf).append(ok ? " yes" : " no");
            }
            out.put("certs", sha1s.size());
            out.put("registered", registered);
            out.put("allRegistered", !sha1s.isEmpty() && registered == sha1s.size());
            out.put("details", details);
            out.put("detail", detailText.toString());
        } catch (Exception e) {
            out.put("certs", -1);
            out.put("registered", 0);
            out.put("allRegistered", false);
        }
        call.resolve(out);
    }
}
