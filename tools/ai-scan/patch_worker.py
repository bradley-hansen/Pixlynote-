#!/usr/bin/env python3
"""COS-86: automatic AI-generated photo label for the misty-frog Worker.

Usage: python3 tools/ai-scan/patch_worker.py <deployed worker.js> <out.js>

Adds tools/ai-scan/ai_scan_module.js and:
  POST /ai/scan-post {postId, idToken, head?}   (Origin-checked like every other POST route; body up to ~420 KB)
  scheduled(): the same catch-up scan for posts whose app never called the route (runs on every existing cron tick)
Needs NO new secret: the vision call uses the Gemini key the Worker already has (GEMINI_API_KEY or GEMINI_SECRET_KEY) and
FIREBASE_SA_JSON for the trusted write. Optional plain variables: AI_SCAN_THRESHOLD (0.5-0.99, default 0.8),
AI_SCAN_DAILY (default 400 vision calls/day), AI_SCAN_MAX_TRIES (default 3), AI_SCAN_SWEEP_BATCH (default 20).
Without a Gemini key the metadata check still works and photos with no AI markers simply stay unlabeled.
Nothing is deployed by this script.
"""
import os, sys

HERE = os.path.dirname(os.path.abspath(__file__))


def main():
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    src = open(sys.argv[1], encoding="utf-8").read()
    module = open(os.path.join(HERE, "ai_scan_module.js"), encoding="utf-8").read()
    # The module ends with a Node-only export block for unit tests; it must not ship in the Worker.
    a, b = module.index("// <test-exports>"), module.index("// </test-exports>") + len("// </test-exports>")
    module = module[:a] + module[b:]

    def rep(old, new, count=1):
        nonlocal src
        n = src.count(old)
        if n != count:
            raise SystemExit("anchor found %d times (want %d): %r" % (n, count, old[:90]))
        src = src.replace(old, new)

    for name in ("async function fsGetDocAdmin(", "async function fsPatchExisting(", "async function fsAdminToken(", "function fsVal(",
                 "const fsBase =", "const GEMINI_MODELS", "const json =", "async function verifyFirebaseIdToken("):
        if name not in src:
            raise SystemExit("base Worker is missing " + name)
    if "handleAiScanPost" in src:
        raise SystemExit("already patched")

    rep("export default {\n", module + "\nexport default {\n")
    rep('const maxBody = path === "/ai/caption" ? MAX_IMAGE_B64 + 4000 : 20000;',
        'const maxBody = path === "/ai/scan-post" ? 420000 : (path === "/ai/caption" ? MAX_IMAGE_B64 + 4000 : 20000);')
    rep('      if (path === "/ai/caption") return handleAi("caption", req, env, cors, body);\n',
        '      if (path === "/ai/scan-post") return handleAiScanPost(req, env, cors, body);\n'
        '      if (path === "/ai/caption") return handleAi("caption", req, env, cors, body);\n')
    rep("async scheduled(event, env, ctx) { ctx.waitUntil(legacyTermsScheduled(event, env)); },",
        "async scheduled(event, env, ctx) { ctx.waitUntil(Promise.all([legacyTermsScheduled(event, env), aiScanScheduled(event, env)])); },")
    open(sys.argv[2], "w", encoding="utf-8").write(src)
    print("wrote", sys.argv[2])


if __name__ == "__main__":
    main()
