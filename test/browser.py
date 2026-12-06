"""
End-to-end browser test of the member portal.

Drives the REAL Worker (served by test/serve.mjs) with Chromium:
  member types email -> gets a private feed URL -> the feed works ->
  the episode downloads -> a non-member is blocked -> removing a member
  kills their existing link immediately.

    python3 test/browser.py
"""
import os
import re
import socket
import subprocess
import sys
import time

from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from browser_launch import launch_options

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8799
BASE = f"http://127.0.0.1:{PORT}"

RESULTS = {"ok": 0, "fail": 0}


def check(name, cond, extra=""):
    if cond:
        RESULTS["ok"] += 1
        print(f"  ok   {name}")
    else:
        RESULTS["fail"] += 1
        print(f"  FAIL {name} {extra}")


def wait_for_port(port, tries=60):
    for _ in range(tries):
        try:
            s = socket.create_connection(("127.0.0.1", port), timeout=0.3)
            s.close()
            return True
        except OSError:
            time.sleep(0.2)
    return False


def main():
    srv = subprocess.Popen(
        ["node", f"{HERE}/test/serve.mjs"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    if not wait_for_port(PORT):
        srv.terminate()
        print("server did not start")
        return 1

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(**launch_options())
            page = browser.new_page(viewport={"width": 1280, "height": 900})

            print("\n=== member portal ===\n")

            # 1. landing page
            page.goto(BASE + "/", wait_until="networkidle")
            check("landing page loads", page.locator("h1").inner_text() == "Winners Richmond Sermons")
            check("email field present", page.locator("#email").is_visible())

            # 2. unknown email is refused
            page.fill("#email", "stranger@example.com")
            page.click("button[type=submit]")
            page.wait_for_load_state("networkidle")
            check("unknown email refused", page.locator(".msg.bad").is_visible())
            check("no feed url leaks to a stranger", not page.locator("#feedurl").is_visible())

            # 3. known email is accepted
            page.goto(BASE + "/", wait_until="networkidle")
            page.fill("#email", "alice@example.com")
            page.click("button[type=submit]")
            page.wait_for_load_state("networkidle")
            check("known email accepted", page.locator(".msg.ok").is_visible())
            feed_url = page.input_value("#feedurl")
            check("feed url issued", feed_url.startswith(BASE + "/feed.xml?e="))

            # 4. copy button
            page.click("#copy")
            check("copy button works", page.locator("#copy").inner_text() == "Copied")

            # 5. the podcast app fetches the feed
            resp = page.request.get(feed_url)
            xml = resp.text()
            check("feed served to the app", resp.status == 200, f"status={resp.status}")
            check("all 117 items present", xml.count("<item>") == 117, f"got {xml.count('<item>')}")
            check("no raw r2.dev links", "r2.dev" not in xml)
            check("marked private for directories", "<itunes:block>Yes</itunes:block>" in xml)

            # 6. the app downloads an episode
            enc = re.search(r'<enclosure[^>]*url="([^"]+)"', xml).group(1).replace("&amp;", "&")
            ar = page.request.get(enc)
            check("episode downloads", ar.status == 200, f"status={ar.status}")
            check("episode has content", len(ar.body()) > 0)

            # 7. range request (the app seeks within an episode)
            rr = page.request.get(enc, headers={"range": "bytes=0-99"})
            check("range request works", rr.status in (200, 206), f"status={rr.status}")

            # 8. a non-member replays alice's link
            bad = page.request.get(feed_url.replace("alice%40example.com", "mallory%40example.com"))
            check("impostor blocked", bad.status == 403, f"status={bad.status}")

            # the member link opens the recordings in a BROWSER
            # The feed URL already holds this member's signed token, so
            # reuse it for the browser link.
            member_query = feed_url.split("/feed.xml?", 1)[1]
            memberHome = page.request.get(BASE + "/?" + member_query)
            check("the member link works in a browser", memberHome.status == 200,
                  f"status={memberHome.status}")
            mh = memberHome.text()
            check("the member link shows the recordings", mh.count("<article") == 117,
                  f"got {mh.count('<article')}")
            check("the member link is not the sign-in form", 'type="email"' not in mh)
            memberNoKey = page.request.get(BASE + "/")
            check("no credentials still shows the sign-in form",
                  'type="email"' in memberNoKey.text())

            # the browsable archive, in per-member mode
            page.goto(BASE + "/", wait_until="networkidle")
            page.fill("#email", "alice@example.com")
            page.click("button[type=submit]")
            page.wait_for_load_state("networkidle")
            check("portal offers the archive link", page.locator("#browse").is_visible())
            href = page.locator("#browse").get_attribute("href")
            check("archive link is signed to this member", "e=alice%40example.com" in href, href)
            arc = page.request.get(href)
            check("archive page served", arc.status == 200, f"status={arc.status}")
            arch = arc.text()
            check("archive lists every episode", arch.count("<article") == 117,
                  f"got {arch.count('<article')}")
            check("archive players use the member credential",
                  "e=alice%40example.com" in arch)
            check("archive has no raw spaces in any src",
                  all(" " not in m for m in re.findall(r'src="([^"]+)"', arch)))
            asrc = re.search(r'<audio[^>]*src="([^"]+)"', arch).group(1)
            # The page escapes "&" as "&amp;" in the attribute - that is correct
            # HTML. The browser decodes it before making the request.
            asrc = asrc.replace("&amp;", "&")
            ar3 = page.request.get(asrc)
            check("archive audio plays", ar3.status == 200, f"status={ar3.status}")
            # A bad credential must NOT show the recordings. It shows the
            # sign-in form instead - which is the same "no access" outcome,
            # just friendlier than a 403.
            badArc = page.request.get(BASE + "/archive?e=alice%40example.com&t=wrong")
            check("archive with a bad token shows no recordings",
                  "<article" not in badArc.text(), f"status={badArc.status}")
            otherArc = page.request.get(BASE + "/archive")
            check("archive without credentials refused", otherArc.status == 404,
                  f"status={otherArc.status}")

            # 9. removing a member kills their existing link immediately
            page.request.get(BASE + "/__drop/alice@example.com")
            dead = page.request.get(feed_url)
            check("removed member's link stops working", dead.status == 403, f"status={dead.status}")

            browser.close()
    finally:
        srv.terminate()

    print(f"\n  {RESULTS['ok']} passed, {RESULTS['fail']} failed\n")
    return 1 if RESULTS["fail"] else 0


if __name__ == "__main__":
    sys.exit(main())
