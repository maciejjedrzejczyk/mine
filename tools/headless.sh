#!/usr/bin/env python3
"""Run a headless-browser harness and print its <pre> report (+ optional screenshot).

usage: ./tools/headless.sh <path?query> [screenshot.png]

Port comes from $PORT (default 8000) — start the server with
`python3 -m http.server $PORT`. Set $VTB to give a slow page more virtual time
(default 120000 ms. The budget is virtual: play.html burns 55 s of it in about 5 s of wall clock, because
headless Chrome advances the clock per rAF frame, and a page that runs out of budget
mid-suite just stops printing - which reads as a flaky gate but is a short budget. The
report logs "virtual clock at report" so the headroom is visible.)

Exit status (T-01 / F-10): 0 only when the page reported a pass. The harness pages
set document.title to "PASS" or "FAIL n" and end their report with a
"RESULT PASS|FAIL n" line; either one saying FAIL makes this exit 1. A page that
produced no report at all (crash, missing script, 404) also exits 1 — silence is not
a pass.
"""
import subprocess, sys, re, html, os

CH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
PORT = os.environ.get("PORT", "8000")
url = "http://localhost:%s/%s" % (PORT, sys.argv[1].lstrip("/"))
args = [CH, "--headless=new", "--virtual-time-budget=" + os.environ.get("VTB", "120000"), "--dump-dom", url]
if len(sys.argv) > 2:
    args += ["--window-size=" + os.environ.get("WS", "1200,700"), "--screenshot=" + sys.argv[2]]
r = subprocess.run(args, capture_output=True, text=True)
dom = r.stdout

title = ""
m = re.search(r"<title[^>]*>(.*?)</title>", dom, re.S)
if m:
    title = html.unescape(m.group(1)).strip()

report = ""
m = re.search(r"<pre[^>]*>(.*?)</pre>", dom, re.S)
if m:
    report = html.unescape(re.sub(r"<[^>]+>", "", m.group(1))).strip()
    print(report)

verdict, why = 1, "no verdict"
result = re.search(r"^RESULT\s+(PASS|FAIL)\b.*$", report, re.M)
if result:
    verdict, why = (0 if result.group(1) == "PASS" else 1), result.group(0)
elif title.startswith("PASS") or title.startswith("FAIL"):
    verdict, why = (0 if title.startswith("PASS") else 1), "title=" + title
elif report:
    why = "report has no RESULT line (title=%r)" % title
else:
    why = "no report at all (page failed to load or threw before reporting)"

print("# %s: %s  [%s]" % ("PASS" if verdict == 0 else "FAIL", url, why))
for line in r.stderr.splitlines():
    if "bytes written" in line or "ERROR" in line and "task_policy" not in line and "cv_display" not in line:
        print("#", line.strip())
sys.exit(verdict)
