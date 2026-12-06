"""
Browser test for the SIMPLE shared-key setup: one URL for everyone.

Same portal, same flow, but the feed link does not change per person and
carries no email address.

    python3 test/browser_shared.py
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
PORT = 8801
BASE = f"http://127.0.0.1:{PORT}"
SHARED_KEY = "the-one-secret-key-everyone-shares"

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
    import os

    env_vars = dict(os.environ)
    env_vars["PORT"] = str(PORT)
    env_vars["SHARED_KEY"] = SHARED_KEY

    srv = subprocess.Popen(
        ["node", f"{HERE}/test/serve.mjs"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        env=env_vars,
    )
    if not wait_for_port(PORT):
        srv.terminate()
        print("server did not start")
        return 1

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(**launch_options())
            page = browser.new_page(viewport={"width": 1280, "height": 900})

            print("\n=== simple mode: one URL for everyone ===\n")

            # 1. a stranger is turned away
            page.goto(BASE + "/", wait_until="networkidle")
            page.fill("#email", "stranger@example.com")
            page.click("button[type=submit]")
            page.wait_for_load_state("networkidle")
            check("stranger refused", page.locator(".msg.bad").is_visible())
            check("stranger sees no feed link", not page.locator("#feedurl").is_visible())

            # 2. a member gets the link
            page.goto(BASE + "/", wait_until="networkidle")
            page.fill("#email", "alice@example.com")
            page.click("button[type=submit]")
            page.wait_for_load_state("networkidle")
            check("member accepted", page.locator(".msg.ok").is_visible())
            alice_url = page.input_value("#feedurl")
            check("link carries the shared key", f"k={SHARED_KEY}" in alice_url)
            check("link carries no email", "alice%40example.com" not in alice_url)

            # 3. a DIFFERENT member gets the SAME link
            page.goto(BASE + "/", wait_until="networkidle")
            page.fill("#email", "bob@example.com")
            page.click("button[type=submit]")
            page.wait_for_load_state("networkidle")
            bob_url = page.input_value("#feedurl")
            check("everyone gets the SAME link", alice_url == bob_url, f"{alice_url}\n      vs {bob_url}")

            # 4. that link works for the podcast app
            resp = page.request.get(alice_url)
            xml = resp.text()
            check("feed served", resp.status == 200, f"status={resp.status}")
            check("all 117 items", xml.count("<item>") == 117, f"got {xml.count('<item>')}")
            check("no member email leaks in the feed", "example.com" not in xml)
            check("marked private for directories", "<itunes:block>Yes</itunes:block>" in xml)

            # 5. the episode downloads and seeks
            enc = re.search(r'<enclosure[^>]*url="([^"]+)"', xml).group(1).replace("&amp;", "&")
            ar = page.request.get(enc)
            check("episode downloads", ar.status == 200, f"status={ar.status}")
            rr = page.request.get(enc, headers={"range": "bytes=0-99"})
            check("seeking works", rr.status in (200, 206), f"status={rr.status}")

            # 6. the member link opens the recordings in a BROWSER
            #    (this is the whole point of the link we hand out)
            home = page.request.get(BASE + "/?k=" + SHARED_KEY)
            check("the member link works in a browser", home.status == 200,
                  f"status={home.status}")
            homeHtml = home.text()
            check("the member link shows the recordings",
                  homeHtml.count("<article") == 117,
                  f"got {homeHtml.count('<article')}")
            check("the member link has play buttons",
                  homeHtml.count("<audio") == 117,
                  f"got {homeHtml.count('<audio')}")
            check("the member link is not the sign-in form",
                  'type="email"' not in homeHtml)
            homeNoKey = page.request.get(BASE + "/")
            check("no key still shows the sign-in form",
                  'type="email"' in homeNoKey.text())
            homeBadKey = page.request.get(BASE + "/?k=wrong-key")
            check("a wrong key shows the sign-in form, not the recordings",
                  "<article" not in homeBadKey.text())

            # 7. the browsable archive on the website
            browse = page.request.get(BASE + "/archive?k=" + SHARED_KEY)
            check("archive page served", browse.status == 200, f"status={browse.status}")
            arch = browse.text()
            check("archive lists every episode", arch.count("<article") == 117,
                  f"got {arch.count('<article')}")
            check("archive has inline players", arch.count("<audio") == 117,
                  f"got {arch.count('<audio')}")
            check("archive shows a real date", "15 November 2026" in arch)
            check("archive shows a duration", "40:15" in arch)
            check("archive links use percent-encoding",
                  " " not in re.search(r'<audio[^>]*src="([^"]+)"', arch).group(1))
            check("archive has no raw spaces in any src",
                  all(" " not in m for m in re.findall(r'src="([^"]+)"', arch)))
            noArch = page.request.get(BASE + "/archive")
            check("archive without a key refused", noArch.status == 404,
                  f"status={noArch.status}")
            # A wrong key must not show the recordings - it shows the
            # sign-in form instead.
            badArch = page.request.get(BASE + "/archive?k=wrong-key")
            check("archive with a wrong key shows no recordings",
                  "<article" not in badArch.text(), f"status={badArch.status}")
            # the archive's audio URLs must actually serve the audio
            asrc = re.search(r'<audio[^>]*src="([^"]+)"', arch).group(1)
            ar2 = page.request.get(asrc)
            check("archive audio plays", ar2.status == 200, f"status={ar2.status}")

            # 7. the portal offers a link to the archive
            page.goto(BASE + "/", wait_until="networkidle")
            page.fill("#email", "alice@example.com")
            page.click("button[type=submit]")
            page.wait_for_load_state("networkidle")
            check("portal links to the archive", page.locator("#browse").is_visible())
            page.click("#browse")
            page.wait_for_load_state("networkidle")
            check("archive opens in the browser", page.locator("h1").is_visible())
            check("archive has a heading",
                  "Winners Richmond Sermons" in page.locator("h1").inner_text())

            # 8. guessing the key does not work
            guessed = page.request.get(BASE + "/feed.xml?k=wrong-key")
            check("wrong key refused", guessed.status == 403, f"status={guessed.status}")
            noKey = page.request.get(BASE + "/feed.xml")
            check("no key refused", noKey.status == 403, f"status={noKey.status}")
            badAudio = page.request.get(re.sub(r"k=[^&]+", "k=wrong", enc))
            check("wrong key on audio refused", badAudio.status == 403, f"status={badAudio.status}")

            browser.close()
    finally:
        srv.terminate()

    print(f"\n  {RESULTS['ok']} passed, {RESULTS['fail']} failed\n")
    return 1 if RESULTS["fail"] else 0


if __name__ == "__main__":
    sys.exit(main())
