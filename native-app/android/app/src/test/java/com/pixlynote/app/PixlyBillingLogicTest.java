package com.pixlynote.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.Arrays;
import java.util.Collections;
import org.junit.Test;

public class PixlyBillingLogicTest {

    @Test
    public void onlyTheTwoPixlynoteSubscriptionsAreAllowed() {
        assertTrue(PixlyBillingLogic.isAllowedProduct("pixlynote_plus"));
        assertTrue(PixlyBillingLogic.isAllowedProduct("pixlynote_business_plus"));
        assertFalse(PixlyBillingLogic.isAllowedProduct("pixlynote_plus "));
        assertFalse(PixlyBillingLogic.isAllowedProduct("android.test.purchased"));
        assertFalse(PixlyBillingLogic.isAllowedProduct(null));
        assertEquals("plus-monthly", PixlyBillingLogic.basePlanFor("pixlynote_plus"));
        assertEquals("business-plus-monthly", PixlyBillingLogic.basePlanFor("pixlynote_business_plus"));
        assertNull(PixlyBillingLogic.basePlanFor("other"));
    }

    @Test
    public void accountIdMustBeASha256Hex() {
        assertTrue(PixlyBillingLogic.isValidAccountId("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"));
        assertFalse(PixlyBillingLogic.isValidAccountId("0123456789ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef"));
        assertFalse(PixlyBillingLogic.isValidAccountId("bradley_hansen"));
        assertFalse(PixlyBillingLogic.isValidAccountId(""));
        assertFalse(PixlyBillingLogic.isValidAccountId(null));
    }

    @Test
    public void picksThePlainBasePlanOfferOnly() {
        java.util.List<PixlyBillingLogic.Offer> offers = Arrays.asList(
            new PixlyBillingLogic.Offer("plus-monthly", "intro-50", "tok-intro"),
            new PixlyBillingLogic.Offer("plus-yearly", null, "tok-year"),
            new PixlyBillingLogic.Offer("plus-monthly", null, "tok-base"));
        assertEquals("tok-base", PixlyBillingLogic.pickOfferToken(offers, "plus-monthly"));
        assertNull(PixlyBillingLogic.pickOfferToken(offers, "business-plus-monthly"));
        assertNull(PixlyBillingLogic.pickOfferToken(Collections.emptyList(), "plus-monthly"));
        assertNull(PixlyBillingLogic.pickOfferToken(null, "plus-monthly"));
    }

    @Test
    public void mapsBillingResponseCodes() {
        assertEquals("canceled", PixlyBillingLogic.statusFor(1));
        assertEquals("already_owned", PixlyBillingLogic.statusFor(7));
        assertEquals("not_found", PixlyBillingLogic.statusFor(4));
        assertEquals("unavailable", PixlyBillingLogic.statusFor(3));
        assertEquals("network", PixlyBillingLogic.statusFor(12));
        assertEquals("network", PixlyBillingLogic.statusFor(-1));
        assertEquals("error", PixlyBillingLogic.statusFor(5));
        assertEquals("error", PixlyBillingLogic.statusFor(6));
    }

    @Test
    public void onlyTheFourPromoteProductsAreOneTimeProducts() {
        assertTrue(PixlyBillingLogic.isPromoteProduct("promote_5"));
        assertTrue(PixlyBillingLogic.isPromoteProduct("promote_25"));
        assertTrue(PixlyBillingLogic.isPromoteProduct("promote_100"));
        assertTrue(PixlyBillingLogic.isPromoteProduct("promote_500"));
        assertFalse(PixlyBillingLogic.isPromoteProduct("promote_50"));
        assertFalse(PixlyBillingLogic.isPromoteProduct("pixlynote_plus"));
        assertFalse(PixlyBillingLogic.isPromoteProduct(null));
        // Promote products are not subscriptions, and subscriptions are not Promote products.
        assertFalse(PixlyBillingLogic.isAllowedProduct("promote_25"));
        assertNull(PixlyBillingLogic.basePlanFor("promote_25"));
        assertTrue(PixlyBillingLogic.isOurProduct("promote_25"));
        assertTrue(PixlyBillingLogic.isOurProduct("pixlynote_business_plus"));
        assertFalse(PixlyBillingLogic.isOurProduct("android.test.purchased"));
    }

    @Test
    public void promoteOrderIdIs24LowercaseHex() {
        assertTrue(PixlyBillingLogic.isValidOrderId("0123456789abcdef01234567"));
        assertFalse(PixlyBillingLogic.isValidOrderId("0123456789ABCDEF01234567"));
        assertFalse(PixlyBillingLogic.isValidOrderId("0123456789abcdef0123456"));
        assertFalse(PixlyBillingLogic.isValidOrderId("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"));
        assertFalse(PixlyBillingLogic.isValidOrderId(null));
    }

    @Test
    public void picksThePlainOneTimePurchaseOptionOnly() {
        java.util.List<PixlyBillingLogic.OneTimeOffer> offers = Arrays.asList(
            new PixlyBillingLogic.OneTimeOffer("launch-10-off", "tok-discount", false),
            new PixlyBillingLogic.OneTimeOffer(null, "tok-preorder", true),
            new PixlyBillingLogic.OneTimeOffer(null, "tok-plain", false));
        assertEquals(2, PixlyBillingLogic.pickOneTimeOffer(offers));
        assertEquals(-1, PixlyBillingLogic.pickOneTimeOffer(Arrays.asList(new PixlyBillingLogic.OneTimeOffer("x", "t", false))));
        assertEquals(-1, PixlyBillingLogic.pickOneTimeOffer(Collections.emptyList()));
        assertEquals(-1, PixlyBillingLogic.pickOneTimeOffer(null));
    }
}
