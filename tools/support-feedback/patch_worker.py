#!/usr/bin/env python3
"""Add POST /support/feedback to the live misty-frog-0c99 Worker.

Usage: python3 tools/support-feedback/patch_worker.py <LIVE worker.js> <out.js>

Splices tools/support-feedback/support_feedback_module.js (test-export block removed)
into a copy of the currently deployed Worker, wires the route, and adds
support_feedback: true on GET /health. Nothing is deployed by this script.
"""
import os, sys

HERE = os.path.dirname(os.path.abspath(__file__))


def main():
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    src = open(sys.argv[1], encoding="utf-8").read()
    module = open(os.path.join(HERE, "support_feedback_module.js"), encoding="utf-8").read()
    a, b = module.index("// <test-exports>"), module.index("// </test-exports>") + len("// </test-exports>")
    module = module[:a] + module[b:]
    if "/support/feedback" in src or "handleSupportFeedback" in src:
        raise SystemExit("base Worker already has /support/feedback; refusing to patch twice")
    for name in ("const json =", "const USER_RE =", "const EMAIL_RE =", "const FROM =",
                 "async function deliver(", "export default {\n"):
        if name not in src:
            raise SystemExit("base Worker is missing " + name.strip())

    def rep(old, new):
        nonlocal src
        n = src.count(old)
        if n != 1:
            raise SystemExit("anchor found %d times (want 1): %r" % (n, old[:120]))
        src = src.replace(old, new)

    rep("export default {\n", module.rstrip() + "\n\nexport default {\n")
    rep("return json({ ok: true, two_factor:",
        "return json({ ok: true, support_feedback: true, two_factor:")
    rep('      if (path === "/email") return handleEmail(req, env, cors, body, false);\n',
        '      if (path === "/email") return handleEmail(req, env, cors, body, false);\n'
        '      if (path === "/support/feedback") return handleSupportFeedback(req, env, cors, body);\n')
    open(sys.argv[2], "w", encoding="utf-8").write(src)
    print("wrote", sys.argv[2])


if __name__ == "__main__":
    main()
