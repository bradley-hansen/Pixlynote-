package com.pixlynote.app;

import java.util.List;

/**
 * Pure rules for PixlyBillingPlugin (no Android types, so they run as plain JVM unit tests).
 *
 * Pixlynote sells exactly two Google Play subscriptions. Anything else the page asks for is refused before Play is
 * called. The page passes a SHA-256 hex of the signed-in Firebase uid as the obfuscated account id; the Worker checks
 * it against the purchase so one Pixlynote account cannot claim another account's subscription.
 */
final class PixlyBillingLogic {
    private PixlyBillingLogic() {}

    static final String PLUS = "pixlynote_plus";
    static final String PLUS_BASE_PLAN = "plus-monthly";
    static final String BUSINESS_PLUS = "pixlynote_business_plus";
    static final String BUSINESS_PLUS_BASE_PLAN = "business-plus-monthly";

    static boolean isAllowedProduct(String productId) {
        return PLUS.equals(productId) || BUSINESS_PLUS.equals(productId);
    }

    /** The one base plan each product may be bought on. */
    static String basePlanFor(String productId) {
        if (PLUS.equals(productId)) return PLUS_BASE_PLAN;
        if (BUSINESS_PLUS.equals(productId)) return BUSINESS_PLUS_BASE_PLAN;
        return null;
    }

    // Promote (one-time, consumable): one Play product per fixed price. The id carries the US dollar price, so a product
    // always costs the same; what that price buys (time and views) is set by the Worker from the current Promote tiers.
    static final String PROMOTE_5 = "promote_5";
    static final String PROMOTE_25 = "promote_25";
    static final String PROMOTE_100 = "promote_100";
    static final String PROMOTE_500 = "promote_500";
    static final List<String> PROMOTE_PRODUCTS = java.util.Arrays.asList(PROMOTE_5, PROMOTE_25, PROMOTE_100, PROMOTE_500);

    static boolean isPromoteProduct(String productId) {
        return productId != null && PROMOTE_PRODUCTS.contains(productId);
    }

    /** Any Pixlynote product this plugin may touch (the two subscriptions or a Promote product). */
    static boolean isOurProduct(String productId) {
        return isAllowedProduct(productId) || isPromoteProduct(productId);
    }

    /** The Worker's Promote order id (24 lowercase hex), sent to Play as the obfuscated profile id. */
    static boolean isValidOrderId(String id) {
        return id != null && id.matches("[a-f0-9]{24}");
    }

    /** One one-time purchase option / offer as Play lists it. */
    static final class OneTimeOffer {
        final String offerId;
        final String token;
        final boolean special;   // pre-order or rental: never used for Promote
        OneTimeOffer(String offerId, String token, boolean special) { this.offerId = offerId; this.token = token; this.special = special; }
    }

    /** Index of the plain purchase option (no discount offer, no pre-order or rental), or -1. */
    static int pickOneTimeOffer(List<OneTimeOffer> offers) {
        if (offers == null) return -1;
        for (int i = 0; i < offers.size(); i++) {
            OneTimeOffer o = offers.get(i);
            if (o != null && !o.special && (o.offerId == null || o.offerId.isEmpty())) return i;
        }
        return -1;
    }

    static boolean isValidAccountId(String id) {
        return id != null && id.matches("[a-f0-9]{64}");
    }

    /** One subscription offer as Play lists it: base plan id, offer id (null for the plain base plan) and its token. */
    static final class Offer {
        final String basePlanId;
        final String offerId;
        final String token;
        Offer(String basePlanId, String offerId, String token) { this.basePlanId = basePlanId; this.offerId = offerId; this.token = token; }
    }

    /** The plain base-plan offer (no promo offer) for the expected base plan, or null when Play has none. */
    static String pickOfferToken(List<Offer> offers, String basePlanId) {
        if (offers == null || basePlanId == null) return null;
        for (Offer o : offers) {
            if (o != null && basePlanId.equals(o.basePlanId) && (o.offerId == null || o.offerId.isEmpty()) && o.token != null && !o.token.isEmpty()) return o.token;
        }
        return null;
    }

    // Play Billing response codes (BillingClient.BillingResponseCode), copied so the mapping is testable without Play.
    static final int OK = 0, USER_CANCELED = 1, SERVICE_UNAVAILABLE = 2, BILLING_UNAVAILABLE = 3, ITEM_UNAVAILABLE = 4,
        DEVELOPER_ERROR = 5, ERROR = 6, ITEM_ALREADY_OWNED = 7, ITEM_NOT_OWNED = 8, NETWORK_ERROR = 12,
        SERVICE_DISCONNECTED = -1, FEATURE_NOT_SUPPORTED = -2;

    /** The status the page understands for a billing result that is not a finished purchase. */
    static String statusFor(int code) {
        switch (code) {
            case OK: return "purchased";
            case USER_CANCELED: return "canceled";
            case ITEM_ALREADY_OWNED: return "already_owned";
            case ITEM_UNAVAILABLE: return "not_found";
            case BILLING_UNAVAILABLE:
            case FEATURE_NOT_SUPPORTED: return "unavailable";
            case SERVICE_UNAVAILABLE:
            case SERVICE_DISCONNECTED:
            case NETWORK_ERROR: return "network";
            default: return "error";
        }
    }
}
