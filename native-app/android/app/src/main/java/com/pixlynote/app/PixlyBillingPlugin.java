package com.pixlynote.app;

import android.os.Handler;
import android.os.Looper;
import androidx.annotation.NonNull;
import com.android.billingclient.api.AccountIdentifiers;
import com.android.billingclient.api.AcknowledgePurchaseParams;
import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingFlowParams;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.ProductDetails;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.PurchasesUpdatedListener;
import com.android.billingclient.api.QueryProductDetailsParams;
import com.android.billingclient.api.QueryPurchasesParams;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * Google Play Billing for the two Pixlynote subscriptions (pixlynote_plus / plus-monthly and
 * pixlynote_business_plus / business-plus-monthly). Android app only; the website keeps Stripe.
 *
 * This plugin never grants anything and never acknowledges on its own. The page sends each purchase token to the
 * Worker (POST /play/verify-subscription), which checks it with the Google Play Developer API, saves Plus / Business
 * Plus server-side and acknowledges it. acknowledge() here is only a fallback the page calls after the Worker said the
 * purchase is verified but could not acknowledge it itself. An unacknowledged purchase is refunded by Google after
 * 3 days, so a purchase that never verifies costs the person nothing.
 *
 * Results always resolve with a status the page maps to a message:
 * purchased | pending | canceled | already_owned | not_found | unavailable | network | busy | invalid | error.
 */
@CapacitorPlugin(name = "PixlyBilling")
public class PixlyBillingPlugin extends Plugin implements PurchasesUpdatedListener {

    private BillingClient client;
    private PluginCall purchaseCall;   // the one purchase in flight (resolved from onPurchasesUpdated)
    private final Handler main = new Handler(Looper.getMainLooper());

    private interface Ready { void run(BillingClient c); }
    private interface Failed { void run(BillingResult r); }

    private synchronized BillingClient billing() {
        if (client == null) {
            client = BillingClient.newBuilder(getContext())
                .setListener(this)
                .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
                .build();
        }
        return client;
    }

    private void connected(final Ready ready, final Failed failed) {
        final BillingClient c = billing();
        if (c.isReady()) { ready.run(c); return; }
        try {
            c.startConnection(new BillingClientStateListener() {
                private boolean done = false;
                @Override public void onBillingSetupFinished(@NonNull BillingResult r) {
                    if (done) return; done = true;
                    if (r.getResponseCode() == BillingClient.BillingResponseCode.OK) ready.run(c); else failed.run(r);
                }
                @Override public void onBillingServiceDisconnected() {
                    if (done) return; done = true;
                    failed.run(BillingResult.newBuilder().setResponseCode(BillingClient.BillingResponseCode.SERVICE_DISCONNECTED).build());
                }
            });
        } catch (Exception e) {
            failed.run(BillingResult.newBuilder().setResponseCode(BillingClient.BillingResponseCode.ERROR).setDebugMessage(String.valueOf(e.getMessage())).build());
        }
    }

    private static JSObject status(String status, BillingResult r) {
        JSObject o = new JSObject();
        o.put("status", status);
        if (r != null) {
            o.put("code", r.getResponseCode());
            String m = r.getDebugMessage();
            if (m != null && !m.isEmpty()) o.put("message", m.length() > 200 ? m.substring(0, 200) : m);
        }
        return o;
    }

    private static JSObject purchaseJson(Purchase p) {
        JSObject o = new JSObject();
        List<String> products = p.getProducts();
        o.put("productId", products.isEmpty() ? null : products.get(0));
        o.put("products", new JSArray(products));
        o.put("purchaseToken", p.getPurchaseToken());
        o.put("orderId", p.getOrderId());
        int st = p.getPurchaseState();
        o.put("purchaseState", st == Purchase.PurchaseState.PURCHASED ? "purchased" : (st == Purchase.PurchaseState.PENDING ? "pending" : "unspecified"));
        o.put("acknowledged", p.isAcknowledged());
        o.put("autoRenewing", p.isAutoRenewing());
        o.put("purchaseTime", p.getPurchaseTime());
        AccountIdentifiers ids = p.getAccountIdentifiers();
        o.put("accountId", ids == null ? null : ids.getObfuscatedAccountId());
        return o;
    }

    private static JSArray ourPurchases(List<Purchase> list) {
        JSArray out = new JSArray();
        if (list == null) return out;
        for (Purchase p : list) {
            boolean ours = false;
            for (String id : p.getProducts()) if (PixlyBillingLogic.isAllowedProduct(id)) ours = true;
            if (ours) out.put(purchaseJson(p));
        }
        return out;
    }

    private static boolean anyPending(List<Purchase> list) {
        if (list == null) return false;
        for (Purchase p : list) if (p.getPurchaseState() == Purchase.PurchaseState.PENDING) return true;
        return false;
    }

    private void querySubs(BillingClient c, final PluginCall call, final String statusName, final BillingResult cause) {
        c.queryPurchasesAsync(
            QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.SUBS).build(),
            (r, list) -> {
                if (r.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                    call.resolve(status(PixlyBillingLogic.statusFor(r.getResponseCode()), r));
                    return;
                }
                JSObject o = status(statusName, cause != null ? cause : r);
                o.put("purchases", ourPurchases(list));
                call.resolve(o);
            });
    }

    @PluginMethod
    public void isAvailable(final PluginCall call) {
        connected(c -> {
            JSObject o = new JSObject();
            o.put("available", true);
            call.resolve(o);
        }, r -> {
            JSObject o = status(PixlyBillingLogic.statusFor(r.getResponseCode()), r);
            o.put("available", false);
            call.resolve(o);
        });
    }

    /** Prices for the two subscriptions. notFound lists the ids Play does not know (not created in Play Console yet). */
    @PluginMethod
    public void getProducts(final PluginCall call) {
        connected(c -> {
            List<QueryProductDetailsParams.Product> ask = new ArrayList<>();
            for (String id : Arrays.asList(PixlyBillingLogic.PLUS, PixlyBillingLogic.BUSINESS_PLUS)) {
                ask.add(QueryProductDetailsParams.Product.newBuilder().setProductId(id).setProductType(BillingClient.ProductType.SUBS).build());
            }
            c.queryProductDetailsAsync(QueryProductDetailsParams.newBuilder().setProductList(ask).build(), (r, result) -> {
                if (r.getResponseCode() != BillingClient.BillingResponseCode.OK) { call.resolve(status(PixlyBillingLogic.statusFor(r.getResponseCode()), r)); return; }
                JSArray products = new JSArray();
                List<String> found = new ArrayList<>();
                for (ProductDetails d : result.getProductDetailsList()) {
                    if (!PixlyBillingLogic.isAllowedProduct(d.getProductId())) continue;
                    String base = PixlyBillingLogic.basePlanFor(d.getProductId());
                    JSObject p = new JSObject();
                    p.put("productId", d.getProductId());
                    p.put("title", d.getName());
                    p.put("basePlanId", base);
                    String price = null;
                    List<ProductDetails.SubscriptionOfferDetails> offers = d.getSubscriptionOfferDetails();
                    if (offers != null) for (ProductDetails.SubscriptionOfferDetails o : offers) {
                        if (base.equals(o.getBasePlanId()) && o.getOfferId() == null && !o.getPricingPhases().getPricingPhaseList().isEmpty()) {
                            price = o.getPricingPhases().getPricingPhaseList().get(0).getFormattedPrice();
                        }
                    }
                    p.put("price", price);
                    p.put("available", price != null);
                    products.put(p);
                    if (price != null) found.add(d.getProductId());
                }
                JSArray notFound = new JSArray();
                for (String id : Arrays.asList(PixlyBillingLogic.PLUS, PixlyBillingLogic.BUSINESS_PLUS)) if (!found.contains(id)) notFound.put(id);
                JSObject o = status("ok", r);
                o.put("products", products);
                o.put("notFound", notFound);
                call.resolve(o);
            });
        }, r -> call.resolve(status(PixlyBillingLogic.statusFor(r.getResponseCode()), r)));
    }

    @PluginMethod
    public void purchase(final PluginCall call) {
        final String productId = call.getString("productId", "");
        final String accountId = call.getString("accountId", "");
        final String basePlanId = PixlyBillingLogic.basePlanFor(productId);
        if (!PixlyBillingLogic.isAllowedProduct(productId) || !PixlyBillingLogic.isValidAccountId(accountId)) {
            call.resolve(status("invalid", null));
            return;
        }
        String askedPlan = call.getString("basePlanId", basePlanId);
        if (!basePlanId.equals(askedPlan)) { call.resolve(status("invalid", null)); return; }
        synchronized (this) {
            if (purchaseCall != null) { call.resolve(status("busy", null)); return; }
            purchaseCall = call;
        }
        call.setKeepAlive(true);
        connected(c -> {
            List<QueryProductDetailsParams.Product> ask = Collections.singletonList(
                QueryProductDetailsParams.Product.newBuilder().setProductId(productId).setProductType(BillingClient.ProductType.SUBS).build());
            c.queryProductDetailsAsync(QueryProductDetailsParams.newBuilder().setProductList(ask).build(), (r, result) -> {
                if (r.getResponseCode() != BillingClient.BillingResponseCode.OK) { finish(status(PixlyBillingLogic.statusFor(r.getResponseCode()), r)); return; }
                ProductDetails details = null;
                for (ProductDetails d : result.getProductDetailsList()) if (productId.equals(d.getProductId())) details = d;
                List<PixlyBillingLogic.Offer> offers = new ArrayList<>();
                if (details != null && details.getSubscriptionOfferDetails() != null) {
                    for (ProductDetails.SubscriptionOfferDetails o : details.getSubscriptionOfferDetails()) offers.add(new PixlyBillingLogic.Offer(o.getBasePlanId(), o.getOfferId(), o.getOfferToken()));
                }
                String token = PixlyBillingLogic.pickOfferToken(offers, basePlanId);
                if (details == null || token == null) { finish(status("not_found", r)); return; }
                final BillingFlowParams params = BillingFlowParams.newBuilder()
                    .setProductDetailsParamsList(Collections.singletonList(
                        BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(details).setOfferToken(token).build()))
                    .setObfuscatedAccountId(accountId)
                    .build();
                main.post(() -> {
                    BillingResult launch;
                    try {
                        launch = c.launchBillingFlow(getActivity(), params);
                    } catch (Exception e) {
                        finish(status("error", null));
                        return;
                    }
                    int code = launch.getResponseCode();
                    if (code == BillingClient.BillingResponseCode.OK) return; // result arrives in onPurchasesUpdated
                    if (code == BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED) { PluginCall pc = take(); if (pc != null) querySubs(c, pc, "already_owned", launch); return; }
                    finish(status(PixlyBillingLogic.statusFor(code), launch));
                });
            });
        }, r -> finish(status(PixlyBillingLogic.statusFor(r.getResponseCode()), r)));
    }

    private synchronized PluginCall take() {
        PluginCall c = purchaseCall;
        purchaseCall = null;
        if (c != null) c.setKeepAlive(false);
        return c;
    }

    private void finish(JSObject result) {
        PluginCall c = take();
        if (c != null) c.resolve(result);
    }

    @Override
    public void onPurchasesUpdated(@NonNull BillingResult r, List<Purchase> purchases) {
        int code = r.getResponseCode();
        PluginCall c = take();
        if (c == null) {
            // Not from a purchase() call (e.g. a pending payment finished later): tell the page so it verifies with the Worker.
            JSObject o = status(PixlyBillingLogic.statusFor(code), r);
            o.put("purchases", ourPurchases(purchases));
            notifyListeners("purchasesUpdated", o);
            return;
        }
        if (code == BillingClient.BillingResponseCode.OK) {
            JSObject o = status(anyPending(purchases) ? "pending" : "purchased", r);
            o.put("purchases", ourPurchases(purchases));
            c.resolve(o);
        } else if (code == BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED) {
            final PluginCall pc = c;
            connected(cl -> querySubs(cl, pc, "already_owned", r), fr -> pc.resolve(status("already_owned", r)));
        } else {
            c.resolve(status(PixlyBillingLogic.statusFor(code), r));
        }
    }

    /** Restore: this Google account's active Pixlynote subscriptions. The page verifies each one with the Worker. */
    @PluginMethod
    public void queryPurchases(final PluginCall call) {
        connected(c -> querySubs(c, call, "ok", null), r -> call.resolve(status(PixlyBillingLogic.statusFor(r.getResponseCode()), r)));
    }

    /** Fallback only: the page calls this after the Worker verified the token but could not acknowledge it. */
    @PluginMethod
    public void acknowledge(final PluginCall call) {
        final String token = call.getString("purchaseToken", "");
        if (token == null || token.isEmpty() || token.length() > 4096) { call.resolve(status("invalid", null)); return; }
        connected(c -> c.acknowledgePurchase(AcknowledgePurchaseParams.newBuilder().setPurchaseToken(token).build(), r -> {
            JSObject o = status(r.getResponseCode() == BillingClient.BillingResponseCode.OK ? "ok" : PixlyBillingLogic.statusFor(r.getResponseCode()), r);
            o.put("acknowledged", r.getResponseCode() == BillingClient.BillingResponseCode.OK);
            call.resolve(o);
        }), r -> call.resolve(status(PixlyBillingLogic.statusFor(r.getResponseCode()), r)));
    }

    @Override
    protected void handleOnDestroy() {
        PluginCall c = take();
        if (c != null) c.resolve(status("canceled", null));
        synchronized (this) {
            if (client != null) { try { client.endConnection(); } catch (Exception e) {} client = null; }
        }
    }
}
