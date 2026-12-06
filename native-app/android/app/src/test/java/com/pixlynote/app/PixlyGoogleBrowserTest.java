package com.pixlynote.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class PixlyGoogleBrowserTest {

    @Test
    public void allowsOnlyTheBridgePage() {
        assertTrue(PixlyGoogleBrowserPlugin.isAllowedBridgeUrl("https://pixlynote.com/app-google.html?state=abcdefABCDEF0123_-xy"));
        assertTrue(PixlyGoogleBrowserPlugin.isAllowedBridgeUrl("https://pixlynote.com/app-google.html?state=abcdefABCDEF0123_-xy&mode=link"));
        assertFalse(PixlyGoogleBrowserPlugin.isAllowedBridgeUrl(null));
        assertFalse(PixlyGoogleBrowserPlugin.isAllowedBridgeUrl("http://pixlynote.com/app-google.html?state=abcdefABCDEF0123"));
        assertFalse(PixlyGoogleBrowserPlugin.isAllowedBridgeUrl("https://pixlynote.com.evil.com/app-google.html?state=abcdefABCDEF0123"));
        assertFalse(PixlyGoogleBrowserPlugin.isAllowedBridgeUrl("https://pixlynote.com@evil.com/app-google.html?state=abcdefABCDEF0123"));
        assertFalse(PixlyGoogleBrowserPlugin.isAllowedBridgeUrl("https://pixlynote.com/app-google.html?state=short"));
        assertFalse(PixlyGoogleBrowserPlugin.isAllowedBridgeUrl("https://pixlynote.com/app-google.html?state=abcdefABCDEF0123&next=https://evil.com"));
        assertFalse(PixlyGoogleBrowserPlugin.isAllowedBridgeUrl("https://pixlynote.com/other.html?state=abcdefABCDEF0123"));
        assertFalse(PixlyGoogleBrowserPlugin.isAllowedBridgeUrl("https://pixlynote.com/app-google.html?state=abcdefABCDEF0123#x"));
    }

    @Test
    public void certificateCheckUsesHashesOnly() {
        assertEquals(4, PixlyGoogleBrowserPlugin.REGISTERED_SHA1_HASHES.size());
        assertEquals("CCDD", PixlyGoogleBrowserPlugin.sha1Suffix("AABBCCDDEEFF00112233445566778899AABBCCDD"));
        assertEquals("", PixlyGoogleBrowserPlugin.sha1Suffix("AB"));
        assertEquals("", PixlyGoogleBrowserPlugin.sha1Suffix(null));
        assertFalse(PixlyGoogleBrowserPlugin.isRegisteredSha1(""));
        assertFalse(PixlyGoogleBrowserPlugin.isRegisteredSha1(null));
        assertFalse(PixlyGoogleBrowserPlugin.isRegisteredSha1("0000000000000000000000000000000000000000"));
        assertEquals(40, PixlyGoogleBrowserPlugin.sha1HexUpper(new byte[] {1, 2, 3}).length());
        // SHA-256 of "abc" (known vector) proves the hash helper.
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", PixlyGoogleBrowserPlugin.sha256Hex("abc"));
    }
}
