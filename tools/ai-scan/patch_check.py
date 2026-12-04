#!/usr/bin/env python3
"""COS-86 follow-up: pre-posting AI check (POST /ai/check-image) for the misty-frog Worker.

Usage: python3 tools/ai-scan/patch_check.py <LIVE worker.js that already has the COS-86 scan> <out.js>

Purely additive: tools/ai-scan/ai_check_module.js + one route + a larger body limit for that one route.
Reuses the scan module's detection (aiMetaDetect), threshold, Gemini call and prompt, and the Worker's existing GEMINI key.
Writes nothing (no Firestore, no storage). New optional variable: AI_CHECK_DAILY (default 400 pre-check vision calls/day).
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

    for name in ("async function handleAiScanPost(", "function aiMetaDetect(", "async function aiScanCore(", "async function aiScanGemini(",
                 "function aiScanEnabledCfg(", "const AI_SCAN_MAX_IMAGE", "const AI_SCAN_MAX_HEAD", "async function tfaVerifyIdToken(",
                 "const GEMINI_MODELS", "const json ="):
        if name not in src:
            raise SystemExit("base Worker is missing " + name + " (build on the live Worker that already has the COS-86 scan)")
    if "handleAiCheckImage" in src:
        raise SystemExit("already patched")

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
