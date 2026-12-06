"""
End-to-end playback test with REAL audio.

The other browser tests use a fake R2 that returns the text "AUDIODATA-...".
A browser cannot decode that, so those tests can prove the audio is
AUTHORISED but not that it PLAYS. This test serves a real MP3 and checks
that the <audio> element actually starts playing in the browser.

    python3 test/browser_playback.py
"""
import os
import re
import socket
import subprocess
import sys
import tempfile
import time

from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from browser_launch import launch_options

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8803
BASE = f"http://127.0.0.1:{PORT}"
SHARED_KEY = "playback-test-key"

RESULTS = {"ok": 0, "fail": 0}
# A real temp dir, so this works on Windows as well as macOS/Linux.
REAL_AUDIO = os.path.join(tempfile.gettempdir(), "sermon-gate-real.mp3")


def check(name, cond, extra=""):
    if cond:
        RESULTS["ok"] += 1
        print(f"  ok   {name}")
    else:
        RESULTS["fail"] += 1
        print(f"  FAIL {name} {extra}")


def wait_for_port(port, tries=80):
    for _ in range(tries):
        try:
            s = socket.create_connection(("127.0.0.1", port), timeout=0.3)
            s.close()
            return True
        except OSError:
            time.sleep(0.2)
    return False


def make_real_audio():
    """A 3 second 440Hz MP3, so the browser has something it can decode."""
    if os.path.exists(REAL_AUDIO) and os.path.getsize(REAL_AUDIO) > 1000:
        return True
    for exe in ("ffmpeg", "/usr/bin/ffmpeg"):
        try:
            subprocess.run(
                [exe, "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
                 "-q:a", "9", "-y", REAL_AUDIO],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True,
            )
            return os.path.getsize(REAL_AUDIO) > 1000
        except Exception:
            continue
    return False


def main():
    if not make_real_audio():
        print("Could not make a real MP3 (no ffmpeg). Skipping playback test.")
        return 0

    env_vars = dict(os.environ)
    env_vars["PORT"] = str(PORT)
    env_vars["SHARED_KEY"] = SHARED_KEY
    env_vars["REAL_AUDIO"] = REAL_AUDIO

    srv = subprocess.Popen(
        ["node", f"{HERE}/test/serve.mjs"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env_vars,
    )
    if not wait_for_port(PORT):
        srv.terminate()
        print("server did not start")
        return 1

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(
                **launch_options(),
                args=["--autoplay-policy=no-user-gesture-required"],
            )
            page = browser.new_page(viewport={"width": 1100, "height": 900})

            print("\n=== real audio playback ===\n")

            # 1. get to the archive the way a member would
            page.goto(BASE + "/", wait_until="networkidle")
            page.fill("#email", "alice@example.com")
            page.click("button[type=submit]")
            page.wait_for_load_state("networkidle")
            check("member accepted", page.locator(".msg.ok").is_visible())
            page.click("#browse")
            # The member link points at the root ("/?k=..."), which shows
            # the recordings. /archive is the same page under an alias.
            page.wait_for_url("**/?k=*")
            page.wait_for_load_state("domcontentloaded")
            page.wait_for_selector("article", state="attached", timeout=20000)
            check("archive opened", page.locator("article").count() > 0)
            check("every episode has a player",
                  page.locator("audio").count() == page.locator("article").count())

            # 2. the player must actually load and decode the audio
            page.evaluate("document.querySelectorAll('audio')[0].load()")
            page.wait_for_timeout(2500)
            state = page.evaluate(
                """() => { const a = document.querySelectorAll('audio')[0];
                    return { ready: a.readyState,
                             duration: a.duration,
                             error: a.error ? a.error.code : null,
                             src: a.currentSrc }; }"""
            )
            check("no media error", state["error"] is None,
                  f"error={state['error']}")
            check("browser decoded the audio", state["ready"] >= 2,
                  f"readyState={state['ready']}")
            check("duration is known", isinstance(state["duration"], (int, float))
                  and not (state["duration"] != state["duration"])  # not NaN
                  and state["duration"] > 1.5,
                  f"duration={state['duration']}")

            # 3. pressing play advances the playhead
            played = page.evaluate(
                """async () => {
                    const a = document.querySelectorAll('audio')[0];
                    try { await a.play(); } catch (e) { return { err: String(e) }; }
                    await new Promise(r => setTimeout(r, 1200));
                    return { time: a.currentTime, paused: a.paused };
                }"""
            )
            check("playback started", played.get("time", 0) > 0.3,
                  f"currentTime={played.get('time')} {played.get('err','')}")
            check("player is not paused", played.get("paused") is False)

            # 4. the seek bar works (Range request)
            seeked = page.evaluate(
                """async () => {
                    const a = document.querySelectorAll('audio')[0];
                    a.currentTime = 2.0;
                    await new Promise(r => setTimeout(r, 800));
                    return a.currentTime;
                }"""
            )
            check("seeking works", seeked >= 1.8, f"currentTime={seeked}")

            # 5. the server reports the right type and supports ranges
            src = page.evaluate(
                "() => document.querySelectorAll('audio')[0].currentSrc"
            )
            resp = page.request.get(src)
            check("audio served", resp.status == 200, f"status={resp.status}")
            check("audio has a length", len(resp.body()) > 1000,
                  f"bytes={len(resp.body())}")
            rng = page.request.get(src, headers={"range": "bytes=0-99"})
            check("range request answers 206", rng.status == 206,
                  f"status={rng.status}")
            check("range request reports which bytes it sent",
                  bool(rng.headers.get("content-range")),
                  f"content-range={rng.headers.get('content-range')}")

            browser.close()
    finally:
        srv.terminate()
        try:
            os.remove(REAL_AUDIO)
        except OSError:
            pass

    print(f"\n  {RESULTS['ok']} passed, {RESULTS['fail']} failed")
    return 1 if RESULTS["fail"] else 0


if __name__ == "__main__":
    sys.exit(main())
