#!/usr/bin/env python3
"""COS-86 follow-up: pre-posting AI check (POST /ai/check-image) for the misty-frog Worker.

Usage: python3 tools/ai-scan/patch_check.py <LIVE worker.js that already has the COS-86 scan> <out.js>

FILE LABELS ONLY: tools/ai-scan/ai_check_module.js reuses the scan module's aiMetaDetect (C2PA / IPTC / XMP). No Gemini or other
image-model call, no GEMINI key use. Writes nothing (no Firestore, no storage).
Two modes, picked automatically:
  * base Worker has no /ai/check-image yet: adds the module + one route + a larger body limit for that one route (additive).
  * base Worker already has the earlier vision-based /ai/check-image (live 4ca11eaf): REPLACES just that block with the file-labels-only
    version (route and body limit are already there and are checked, not changed).
Nothing is deployed by this script.
"""
import os, sys

HERE = os.path.dirname(os.path.abspath(__file__))


def main():
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    src = open(sys.argv[1], encoding="utf-8").read()
    module = open(os.path.join(HERE, "ai_check_module.js"), encoding="utf-8").read()
    a, b = module.index("// <test-exports>"), module.index("// </test-exports>") + len("// </test-exports>")
    module = module[:a] + module[b:]

    def rep(old, new):
        nonlocal src
        n = src.count(old)
        if n != 1:
            raise SystemExit("anchor found %d times (want 1): %r" % (n, old[:90]))
        src = src.replace(old, new)

    for name in ("async function handleAiScanPost(", "function aiMetaDetect(", "async function aiScanCore(",
                 "function aiParseDataUrl(", "function aiB64ToBytes(", "const AI_SCAN_MAX_IMAGE", "const AI_SCAN_MAX_HEAD",
                 "async function tfaVerifyIdToken(", "const json ="):
        if name not in src:
            raise SystemExit("base Worker is missing " + name + " (build on the live Worker that already has the COS-86 scan)")
    if "handleAiCheckImage" in src:
        # replace mode: swap only the old pre-check block (marker .. start of the default export)
        start = src.index("// ---------- AI-generated photo PRE-CHECK")
        end = src.index("\nexport default {\n")
        if not (start < end) or src.count("// ---------- AI-generated photo PRE-CHECK") != 1:
            raise SystemExit("cannot find the old pre-check block")
        src = src[:start] + module + src[end:]
        for needle in ('path === "/ai/check-image" ? AI_CHECK_MAX_BODY', 'if (path === "/ai/check-image") return handleAiCheckImage('):
            if src.count(needle) != 1:
                raise SystemExit("route wiring missing in already-patched Worker: " + needle)
        open(sys.argv[2], "w", encoding="utf-8").write(src)
        print("wrote", sys.argv[2], "(replaced the old pre-check block)")
        return

    rep("export default {\n", module + "\nexport default {\n")
    rep('const maxBody = path === "/ai/scan-post" ? 420000 : (path === "/ai/caption" ? MAX_IMAGE_B64 + 4000 : 20000);',
        'const maxBody = path === "/ai/check-image" ? AI_CHECK_MAX_BODY : (path === "/ai/scan-post" ? 420000 : (path === "/ai/caption" ? MAX_IMAGE_B64 + 4000 : 20000));')
    rep('      if (path === "/ai/scan-post") return handleAiScanPost(req, env, cors, body);\n',
        '      if (path === "/ai/scan-post") return handleAiScanPost(req, env, cors, body);\n'
        '      if (path === "/ai/check-image") return handleAiCheckImage(req, env, cors, body);\n')
    open(sys.argv[2], "w", encoding="utf-8").write(src)
    print("wrote", sys.argv[2])


if __name__ == "__main__":
    main()
