package com.pixlynote.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class PixlyGoogleNativeTest {

    @Test
    public void mapsGoogleSignInStatusCodes() {
        assertEquals("canceled", PixlyGoogleNativePlugin.codeFor(12501));
        assertEquals("network", PixlyGoogleNativePlugin.codeFor(7));
        assertEquals("developer_error_10", PixlyGoogleNativePlugin.codeFor(10));
        assertEquals("status_12500", PixlyGoogleNativePlugin.codeFor(12500));
        assertEquals("status_16", PixlyGoogleNativePlugin.codeFor(16));
    }

    @Test
    public void acceptsOnlyAWebClientId() {
        assertTrue(PixlyGoogleNativePlugin.isWebClientId("323043964005-imf5djhijui664kdpko0r4121vjimr32.apps.googleusercontent.com"));
        assertFalse(PixlyGoogleNativePlugin.isWebClientId(null));
        assertFalse(PixlyGoogleNativePlugin.isWebClientId(""));
        assertFalse(PixlyGoogleNativePlugin.isWebClientId("evil.com"));
        assertFalse(PixlyGoogleNativePlugin.isWebClientId("323043964005-abc.apps.googleusercontent.com.evil.com"));
    }
}
