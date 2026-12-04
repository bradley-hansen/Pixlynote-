#!/usr/bin/env python3
"""Remove the Gemini image scan from the deployed misty-frog Worker (COS-86 post label + COS-89 wizard pre-check): FILE LABELS ONLY.

Usage: python3 tools/ai-scan/patch_metadata_only.py <deployed worker.js that has the Gemini-based scan and pre-check> <out.js>

Replaces ONLY the two feature blocks (the COS-86 scan module and the COS-89 pre-check module, which sit next to each other before
`export default {`) with the current tools/ai-scan/ai_scan_module.js + ai_check_module.js. Routes (/ai/scan-post, /ai/check-image), the body
limits, the cron wiring and everything else are checked to be present and are left byte-for-byte alone. The Gemini code that serves
/ai/caption and /ai/chat (callGemini, GEMINI_MODELS) is NOT touched: those are separate features.
Nothing is deployed by this script.
"""
import os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
SCAN_MARK = "// ---------- AI-generated photo label (COS-86"
CHECK_MARK = "// ---------- AI-generated photo PRE-CHECK"


def strip_exports(m):
    a, b = m.index("// <test-exports>"), m.index("// </test-exports>") + len("// </test-exports>")
    return m[:a] + m[b:]


def main():
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    src = open(sys.argv[1], encoding="utf-8").read()
    scan = strip_exports(open(os.path.join(HERE, "ai_scan_module.js"), encoding="utf-8").read())
    check = strip_exports(open(os.path.join(HERE, "ai_check_module.js"), encoding="utf-8").read())
    for mark in (SCAN_MARK, CHECK_MARK, "\nexport default {\n", "async function aiScanScheduled("):
        if src.count(mark) != 1:
            raise SystemExit("anchor found %d times (want 1): %r" % (src.count(mark), mark))
    # Two separate blocks. Other features (the push sender) sit BETWEEN them and must not be touched.
    s0 = src.index(SCAN_MARK)
    sched = src.index("async function aiScanScheduled(")
    s1 = src.index("\n}\n", sched) + 3            # end of aiScanScheduled = end of the scan block
    c0 = src.index(CHECK_MARK)
    c1 = src.index("\nexport default {\n")          # the pre-check block ends where the default export starts
    if not (s0 < sched < s1 <= c0 < c1):
        raise SystemExit("scan and pre-check blocks are not in the expected order")
    between = src[s1:c0]
    if "handlePushNotify" not in between:
        print("note: no push block between the two blocks")
    src = src[:s0] + scan.rstrip("\n") + "\n" + between + check.rstrip("\n") + "\n" + src[c1:]
    for needle in ('path === "/ai/check-image" ? AI_CHECK_MAX_BODY', 'if (path === "/ai/check-image") return handleAiCheckImage(',
                   'if (path === "/ai/scan-post") return handleAiScanPost(', "legacyTermsScheduled(event, env), aiScanScheduled(event, env)])", "const GEMINI_MODELS", "async function callGemini("):
        if src.count(needle) != 1:
            raise SystemExit("expected exactly one of: " + needle)
    # the pre-check and scan blocks must now hold no image-model code
    import re
    code = re.sub(r"//[^\n]*", "", scan + check)
    for bad in ("generativelanguage", "GEMINI_", "aiScanGemini", "AI_SCAN_PROMPT", "inline_data", "x-goog-api-key"):
        if bad in code:
            raise SystemExit("image-model code is still in the AI label blocks: " + bad)
    open(sys.argv[2], "w", encoding="utf-8").write(src)
    print("wrote", sys.argv[2])


if __name__ == "__main__":
    main()
