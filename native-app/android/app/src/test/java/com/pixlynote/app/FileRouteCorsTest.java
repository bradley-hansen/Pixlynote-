package com.pixlynote.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/**
 * The page (https://pixlynote.com) reads photos the Camera plugin returns as https://localhost/_capacitor_file_/... .
 * Only that route may get the CORS grant, and only for the page's own origin.
 */
public class FileRouteCorsTest {
    @Test
    public void fileRouteOnCapacitorOriginIsMatched() {
        assertTrue(MainActivity.isFileRoute("https", "localhost", "/_capacitor_file_/data/user/0/com.pixlynote.app/cache/p.jpg"));
        assertTrue(MainActivity.isFileRoute("HTTPS", "LocalHost", "/_capacitor_file_/x"));
    }

    @Test
    public void everythingElseIsNotMatched() {
        assertFalse("other path on localhost", MainActivity.isFileRoute("https", "localhost", "/index.html"));
        assertFalse("content route is not granted", MainActivity.isFileRoute("https", "localhost", "/_capacitor_content_/x"));
        assertFalse("prefix without slash", MainActivity.isFileRoute("https", "localhost", "/_capacitor_file_x"));
        assertFalse("real site", MainActivity.isFileRoute("https", "pixlynote.com", "/_capacitor_file_/x"));
        assertFalse("other host", MainActivity.isFileRoute("https", "evil.example", "/_capacitor_file_/x"));
        assertFalse("http scheme", MainActivity.isFileRoute("http", "localhost", "/_capacitor_file_/x"));
        assertFalse("no path", MainActivity.isFileRoute("https", "localhost", null));
        assertFalse("no scheme", MainActivity.isFileRoute(null, "localhost", "/_capacitor_file_/x"));
        assertFalse("no host", MainActivity.isFileRoute("https", null, "/_capacitor_file_/x"));
    }

    @Test
    public void grantIsExactlyThePageOrigin() {
        assertEquals("https://pixlynote.com", MainActivity.FILE_ROUTE_CORS_ORIGIN);
        assertNull(MainActivity.withFileRouteCors(null, null));
    }
}
