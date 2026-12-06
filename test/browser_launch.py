"""
Find a Chromium binary for the browser suites.

Playwright's default headless mode wants a separate download
("chromium_headless_shell"). That download is large and can stall or
be blocked on some networks. The full Chromium build that Playwright
also installs works just as well, and so does the Chrome/Edge already
on the machine - so this resolves the best available binary instead
of failing when the headless shell is missing.

    from browser_launch import launch_options
    browser = pw.chromium.launch(**launch_options())

Order of preference:
  1. $PLAYWRIGHT_CHROMIUM        (explicit override)
  2. Playwright's full Chromium build
  3. Microsoft Edge
  4. Google Chrome
  5. nothing - fall back to Playwright's own default
"""
import glob
import os


def _playwright_root():
    explicit = os.environ.get("PLAYWRIGHT_BROWSERS_PATH")
    if explicit and explicit not in ("0", ""):
        return explicit
    local = os.environ.get("LOCALAPPDATA")
    if local:
        return os.path.join(local, "ms-playwright")
    return os.path.join(os.path.expanduser("~"), ".cache", "ms-playwright")


def _first_existing(paths):
    for p in paths:
        if p and os.path.exists(p):
            return p
    return None


def _bundled_chromium():
    root = _playwright_root()
    patterns = [
        "chromium-*/chrome-win64/chrome.exe",
        "chromium-*/chrome-win/chrome.exe",
        "chromium-*/chrome-mac*/Chromium.app/Contents/MacOS/Chromium",
        "chromium-*/chrome-linux/chrome",
        "chromium_headless_shell-*/chrome-headless-shell-win64/chrome-headless-shell.exe",
        "chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell",
    ]
    for pat in patterns:
        hits = sorted(glob.glob(os.path.join(root, pat)))
        if hits:
            return hits[-1]
    return None


SYSTEM_EDGE = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    "/usr/bin/microsoft-edge",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
]

SYSTEM_CHROME = [
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    "/usr/bin/google-chrome",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
]


def launch_options():
    """Return keyword arguments for playwright's chromium.launch()."""
    override = os.environ.get("PLAYWRIGHT_CHROMIUM")
    if override and os.path.exists(override):
        return {"executable_path": override}

    bundled = _bundled_chromium()
    if bundled:
        return {"executable_path": bundled}

    edge = _first_existing(SYSTEM_EDGE)
    if edge:
        return {"executable_path": edge}

    chrome = _first_existing(SYSTEM_CHROME)
    if chrome:
        return {"executable_path": chrome}

    # Nothing found - let Playwright use its own default and report the error.
    return {}
