package com.pixlynote.app;

import android.app.Activity;
import android.content.Intent;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.signin.GoogleSignIn;
import com.google.android.gms.auth.api.signin.GoogleSignInAccount;
import com.google.android.gms.auth.api.signin.GoogleSignInClient;
import com.google.android.gms.auth.api.signin.GoogleSignInOptions;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.tasks.Task;

/**
 * Native Google sign-in screen for when Credential Manager fails with "[16] Account reauth failed".
 *
 * Credential Manager's Sign in with Google runs an "AccountReauth" flow for accounts that already used this app (here:
 * the earlier debug/upload builds). On the Play-signed install that flow fails. Google's own sign-in screen
 * (play-services-auth GoogleSignInClient) does not use that flow: it shows the account chooser / consent as a native
 * Google screen inside the app and returns an ID token for the same web client, so Firebase signInWithCredential
 * gives the same Pixlynote account.
 *
 * Errors are returned as codes: canceled, network, developer_error_10 (Google refused this app's package/certificate),
 * no_token, status_N.
 */
@CapacitorPlugin(name = "PixlyGoogleNative")
public class PixlyGoogleNativePlugin extends Plugin {

    private String lastClientId = null;

    static boolean isWebClientId(String id) {
        return id != null && id.matches("[0-9]{6,20}-[a-z0-9]{10,64}\\.apps\\.googleusercontent\\.com");
    }

    /** Maps a GoogleSignIn ApiException status code to the code the page understands. */
    static String codeFor(int status) {
        switch (status) {
            case 12501: return "canceled";          // SIGN_IN_CANCELLED (person closed the screen)
            case 7: return "network";                // NETWORK_ERROR
            case 10: return "developer_error_10";    // DEVELOPER_ERROR (package/SHA-1/client not accepted)
            default: return "status_" + status;      // incl. 12500 SIGN_IN_FAILED, 16 CANCELED by the system, 8 INTERNAL
        }
    }

    private GoogleSignInClient client(String clientId) {
        GoogleSignInOptions gso = new GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN)
            .requestIdToken(clientId)
            .requestEmail()
            .build();
        return GoogleSignIn.getClient(getActivity(), gso);
    }

    @PluginMethod
    public void signIn(PluginCall call) {
        final String clientId = call.getString("webClientId");
        if (!isWebClientId(clientId)) {
            call.reject("Google sign-in is not set up.", "bad_client_id");
            return;
        }
        lastClientId = clientId;
        final GoogleSignInClient c;
        try {
            c = client(clientId);
        } catch (Exception e) {
            call.reject("Google sign-in is not available on this phone.", "unavailable");
            return;
        }
        // Start from a clean choice so the account chooser always shows (like prompt=select_account). Does not revoke anything.
        // Run on the activity so startActivityForResult is on the UI thread; keep the plugin call until the screen returns.
        final Activity activity = getActivity();
        if (activity == null) {
            call.reject("Google sign-in is not available on this phone.", "unavailable");
            return;
        }
        activity.runOnUiThread(() -> {
            c.signOut().addOnCompleteListener(activity, t -> {
                try {
                    startActivityForResult(call, c.getSignInIntent(), "onSignInResult");
                } catch (Exception e) {
                    call.reject("Could not open Google sign-in.", "open_failed");
                }
            });
        });
    }

    @ActivityCallback
    private void onSignInResult(PluginCall call, ActivityResult result) {
        if (call == null) return; // Capacitor has already dropped the JS call; nothing we can reject.
        Intent data = result.getData();
        if (data == null && result.getResultCode() == Activity.RESULT_CANCELED) {
            call.reject("Google sign-in was canceled.", "canceled");
            return;
        }
        try {
            Task<GoogleSignInAccount> task = GoogleSignIn.getSignedInAccountFromIntent(data);
            GoogleSignInAccount acct = task.getResult(ApiException.class);
            String idToken = acct != null ? acct.getIdToken() : null;
            if (idToken == null || idToken.isEmpty()) {
                call.reject("Google did not return a sign-in token.", "no_token");
                return;
            }
            JSObject out = new JSObject();
            out.put("idToken", idToken);
            call.resolve(out);
        } catch (ApiException e) {
            int sc = e.getStatusCode();
            call.reject("Google sign-in did not finish (" + sc + ").", codeFor(sc));
        } catch (Exception e) {
            call.reject("Google sign-in did not finish.", "failed");
        } finally {
            // Forget the choice on the phone so the next sign-in asks again (the Firebase session is separate).
            try { if (lastClientId != null) client(lastClientId).signOut(); } catch (Exception ignored) { }
        }
    }
}
