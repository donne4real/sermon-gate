# Winners Richmond Sermons — member site and podcast feed

> **Already set up? You are in the right place.** Skip to
> [Everyday commands](#everyday-commands) at the bottom. Everything else in
> this file is the full setup guide, for a fresh install or for reference.
>
> **To update to this version:** copy these files over your existing
> `sermon-gate` folder, then run:
>
> ```powershell
> node repair-config.mjs
> node finish.mjs
> ```

Turns the currently-public podcast into a **members-only** archive.

**The short version:** there is one feed link. Everyone who is registered gets
that same link. Anyone who is not registered cannot get it, and even if they
find it by accident, the podcast directory will not list it.

---

## Quick reference

```
  THE MEMBER LINK  -  this is what you hand out
  ─────────────────
  https://sermons.winnersrva.org/?k=THE_KEY
                                              └────┘
                                              the shared key

  Opened in a browser, this shows every sermon with a play button.
  No app needed.

  FOR PODCAST APPS
  ───────────────
  https://sermons.winnersrva.org/feed.xml?k=THE_KEY
```

**Print that link any time:**

```powershell
node members.mjs link
```

**You never need to know the key.** The script prints it. You only need to
know it if you want to *change* it.

| I want to... | Do this |
|---|---|
| Give members the link | `node members.mjs link` |
| Add someone | `node members.mjs add their@email.com "Name"` |
| Remove someone | `node members.mjs remove their@email.com` |
| See who is on the list | `node members.mjs list` |
| Change the key (locks out everyone) | `npx wrangler secret put SHARED_KEY` |
| Deploy a change | `node finish.mjs` |
| Check everything still works | `node finish.mjs` (it prints the checks) |

**Three secrets exist. You only care about one:**

| Secret | What it is |
|---|---|
| `FEED_SECRET` | **Signs each member's personal link. This is the one that matters.** |
| `ADMIN_SECRET` | Opens the member-management API. Ignore it. |
| ~~`SHARED_KEY`~~ | **Removed on 1 Dec 2026.** It was the single shared link everyone used. See *Per-member links* below. |

The sermon audio never moves. It stays in the same R2 bucket. What changes is
that nothing is reachable without a signed link.

---

## Per-member links — the one thing to understand

**This gate runs in per-member mode.** Every member gets their **own** link,
signed to their own email address:

```
https://sermons.winnersrva.org/feed.xml?e=alice@example.com&t=SIGNED_TOKEN
                                       └───────┘
                                       who it belongs to
```

There is no shared link any more. That link does three jobs at once:

| | |
|---|---|
| **Who is in** | The portal only shows a link to emails on your list. Signing in as an address that is not on the list returns 403. |
| **What they can reach** | Without a valid link, the feed, the archive and every audio file all return **403**. |
| **Who it belongs to** | The link is signed to one email. Remove that person and **their link dies at once** — the others keep working. |

### Do I need to know anything about the links?

**No — not to use them.** `node members.mjs link` prints every member's own
link, and `node members.mjs add someone@church.org` prints the new person's
link straight away.

**Yes — for one thing.** You need to know it if you ever want to rotate
`FEED_SECRET`, which invalidates every saved link at once (see *Changing the
signing key* below).

### Going back to one shared link

Not recommended, but it is one command. Setting `SHARED_KEY` again puts the
Worker straight back into shared mode, where **every** member has the same
URL — so one forward reaches everybody, and removing someone from the list
does not kill a link they already saved.

### The other two secrets

There are two more, and you can ignore both:

| Secret | What it does | Do you care? |
|---|---|---|
| `FEED_SECRET` | Signs the per-member links (the alternative mode). | No. `setup-domain.mjs` sets it for you. |
| `ADMIN_SECRET` | Opens `/api/members` for managing the member list. | No. Leave it unset. |

**If you remember nothing else:** the shared key is the password in the member
link. It is saved in `.secrets.local.json` on your machine, because Cloudflare
never shows it again.

---

## How it works

```
   registered member                  unregistered person
   ─────────────────                  ────────────────────
   opens the portal
   types their email
        │
        │  Worker checks the email against the list in KV
        ▼
   ✔ email is on the list
        │
        │  Worker hands back THE one feed link
        ▼
   ┌──────────────────────────────────────────────┐
   │  https://sermons.xxx.workers.dev/         │
   │        feed.xml?k=<the secret key>            │
   └──────────────────────────────────────────────┘
        │
        │  pasted into Pocket Casts
        ▼
   the app fetches the feed, then each episode
   ─────────────────────────────────────────────────
        │  every episode URL carries the same key
        ▼
   ┌──────────────────────────────────────────────┐
   │  Worker checks the key, then streams from R2  │
   └──────────────────────────────────────────────┘

   unregistered person:
   ✘ portal says "that email is not on the list"
   ✘ without the key, the feed returns 403
   ✘ the audio URLs return 403 without the key
```

**Why the key lives in the URL.** A podcast app is not a browser. It cannot
show a login page or hold a session cookie — it just fetches a URL and saves
what it gets. So the credential has to travel *inside* the URL. Pocket Casts
copies the episode URL out of the feed and fetches it exactly as written, key
and all. The app never needs to know a login exists. This is the same
approach Patreon and Memberful use for private shows.

---

## Two ways to listen

The Worker gives members **two** ways to listen, and both need the same
secret:

| | What it is | Good for |
|---|---|---|
| **The member link** | `https://sermons.winnersrva.org/?k=<KEY>` | **Listening on the website** |
| **The feed** | `https://sermons.winnersrva.org/feed.xml?k=<KEY>` | Pocket Casts and other podcast apps |

**The member link is the one you hand out.** Open it in any browser and the
recordings are right there — every sermon listed with its date, its length
and a **play button on the page**. No app needed, no sign-in screen. This is
the old public page, kept alive behind the key. There is deliberately no
download link — see *Listening, not downloading* below.

The portal shows members both links, clearly labelled:

- *Your link to the sermons* — the browser link, with a big **Open the
  sermons now** button
- *Or subscribe in Pocket Casts* — the RSS feed, for the app

Both pages are protected the same way. No key, you get the sign-in form
instead of the recordings (and 403 on the feed and the audio). The audio
URLs on the page are signed per file, exactly like the ones in the feed, so
an episode link cannot be edited to point at a different file.

### The routes

| Route | What it does | Needs |
|---|---|---|
| `/` | The sign-in form — **or the recordings, if the key is in the URL** | nothing / the key |
| `/feed.xml?k=<KEY>` | The RSS feed for podcast apps | the key |
| `/archive?k=<KEY>` | The browsable episode list (same as `/` with a key) | the key |
| `/audio/<file>?k=<KEY>` | One audio file (supports Range / seeking) | the key |
| `/api/health` | A small JSON status check | nothing |

In per-member mode the key is replaced by `?e=<email>&t=<signed token>`.

### How seeking works (Range requests)

Sermons run from 2 MB to 120 MB, so a player never downloads the whole file
before you can skip ahead. It asks for a slice of the file instead, and the
Worker has to answer that the way HTTP requires:

| What the player asks for | What the Worker answers |
|---|---|
| No `Range` header | `200 OK` and the whole file |
| `Range: bytes=0-1023` | `206 Partial Content` + `Content-Range: bytes 0-1023/<size>` |
| `Range: bytes=1000000-1001023` | `206 Partial Content` + the right slice |
| A range past the end of the file | `416 Range Not Satisfiable` + `Content-Range: bytes */<size>` |

Three details matter here, and each one was a real bug:

1. **R2 wants a `Headers` object**, not the raw header string. Passing the
   string straight through makes R2 throw *"Incorrect type for the 'range'
   field"*, which surfaced to the player as a **500 on every seek**.
2. **A short body must be announced as partial.** Returning the sliced body
   with a plain `200 OK` tells the browser that the slice *is* the whole
   file, so the seek bar can never move past it. The Worker reads
   `object.range` and sends `206` with a `Content-Range` header.
3. **A range R2 cannot satisfy must not become a 500.** R2 throws error
   `10039` for a range that starts past the end of the file — exactly what a
   player sends when it seeks to the very end. The Worker catches it and
   answers `416` with the real file size.

`test/run.mjs` and `test/live-browser.mjs` both check all three.

### Listening, not downloading

The sermons are for listening to, so the archive page offers no way to save
them:

| Where a download used to be | What it is now |
|---|---|
| A **Download** link under every episode | Removed |
| The **Download** button inside the browser's own player menu | Hidden, with `controlslist="nodownload"` on every `<audio>` element |
| Pasting the audio URL into a new tab | Served as `Content-Disposition: inline`, so it plays instead of being saved |

Be clear-eyed about what this does and does not do. It removes the one-click
route, which is what most people would use. It is **not** copy protection:

- Anyone who has the member key can still save the bytes with any HTTP
  client — `curl`, a browser's network tab, a download manager.
- A podcast app **has** to download the file to play it. That is what a
  podcast is. Pocket Casts will cache the audio on the phone like any
  other podcast.

The real protection is the key: the shared key is the credential, and it is
the thing worth keeping secret. If you ever need to revoke access, see
*Going further: one link per person* below — in shared mode, removing
somebody from the list stops them getting the link but does not kill a link
they already saved.

---

## What you need

- Your existing Cloudflare account (the R2 bucket is already in it)
- Node.js 18+ on your machine
- About 15 minutes

**No domain. No DNS change. No email service. No database. No accounts.**

---

## Step 1 — Get the files

> **If you keep this folder in OneDrive** (or Dropbox, iCloud, Google Drive),
> right-click the `sermon-gate` folder → **OneDrive → Always keep on this
> device** for the `node_modules` and `.wrangler` subfolders if they appear.
> Cloud sync clients lock files while they are being written, and that can
> make wrangler fail with a confusing "file not found" error. The source
> files themselves are fine to sync — only the generated folders matter.

You have this folder:

```
sermon-gate/
  src/index.js      the Worker (the whole gate)
  wrangler.toml     configuration
  setup.mjs         one-time setup
  members.mjs       add / remove / list members, show the link
  test/             the test suite
```

Open a terminal in this folder.

---

## Step 1b — Already set this up before? Just run the updater

If you **already have** a working `sermons-gate` folder and are only here to
pick up the new version (the browsable archive with the play buttons, and the
fixes for the audio that would not load), do **not** copy files by hand.

Unzip the new package so it sits **inside** your existing folder:

```
Minimax\
  sermons-gate\        <- your project (the one with wrangler.toml)
    sermon-gate\       <- the new package goes HERE
```

Then, from PowerShell:

```powershell
cd "C:\Users\leyea\OneDrive\Documents\Vibe Coding\Minimax\sermons-gate"
.\update.ps1
```

It does the whole job — **copy → fix the config → deploy**:

| Step | What it does |
|---|---|
| Find the folders | Works out which folder is your project and which holds the new files, from either position |
| Back up | Copies your current files to `backup-<timestamp>\` first |
| Copy | Installs all 21 new files, including the new `src\index.js` |
| Repair | Fixes `PUBLIC_BASE`, the KV id, the Worker name, and `workers_dev` |
| Deploy | Runs `wrangler deploy` against the **live** `sermons` worker |

It is safe to run as many times as you like, and it prints what it did.

### If `.\update.ps1` says "not recognized"

Windows sometimes does not show or copy `.ps1` files. In that case use the
launcher instead — it is a `.cmd` file, which Windows always shows:

```powershell
cd "C:\Users\leyea\OneDrive\Documents\Vibe Coding\Minimax\sermons-gate"
.\run-update.cmd
```

You can also just **double-click `run-update.cmd`** in Explorer. It finds
`update.ps1` for you — in this folder, in `sermon-gate\`, or in any
subfolder — and runs it.

You can also run the package folder itself:

```powershell
cd "C:\Users\leyea\OneDrive\Documents\Vibe Coding\Minimax\sermons-gate\sermon-gate"
.\update.ps1
```

**The marker file.** The package carries a small file called
`.update-source-marker`. `update.ps1` uses it to recognise the new package,
and it is deliberately **never** copied into your project folder — that is
what stops a second run from mistaking your project for the package and
re-deploying old code.

> If you unzip the package by hand and the marker ends up in your project
> folder too, delete it from there. It only belongs inside the package
> folder. (`update.ps1` also copes with it being in both places, but the
> cleanest layout is the one above.)

If it cannot find the package it says so and lists every folder it looked
in — it never guesses.

---

## Step 2 — Run setup

> **Using your own domain (`winnersrva.org`)?** Skip straight to the
> one-shot script — it does everything below plus the custom-domain
> attachment in one run:
>
> ```powershell
> node setup-domain.mjs
> ```
>
> If it says it cannot read the KV namespace id, run this to get it:
>
> ```powershell
> node get-kv-id.mjs
> ```
>
> then pass it straight in:
>
> ```powershell
> node setup-domain.mjs --kv-id <the id>
> ```
>
> If it says it could not attach the custom domain, check why:
>
> ```powershell
> node check-domain.mjs
> ```
>
> That tells you whether the zone is actually in your Cloudflare account
> (it has to be) and what to do about it.
>
> If the zone IS active but the attach still fails, do it through the
> Cloudflare API directly — this script prints the exact API error:
>
> ```powershell
> node attach-domain.mjs
> ```
>
> It is idempotent: if the domain is already attached it says so and
> changes nothing.
>
> It will:
> 1. confirm your Cloudflare login
> 2. find (or create) the `sermon-gate-members` KV namespace
> 3. set `FEED_SECRET`, `ADMIN_SECRET` and `SHARED_KEY`
> 4. attach `sermons.winnersrva.org` as a Custom Domain on the Worker
> 5. write `PUBLIC_BASE` and `workers_dev = false` into `wrangler.toml`
> 6. deploy
>
> **About `SHARED_KEY`:** if this is your first run, it makes a brand new
> random key. If you already have one saved in `.secrets.local.json`, it
> **reuses it** — it never rotates a key you already handed out. If you
> ever want a different key on purpose, see *Changing the key*.
>
> **Before you run it:** buy the domain, then add the zone in the dashboard
> (**Onboard a domain** → `winnersrva.org` → Free plan). The zone must be
> Active for the custom domain to attach.

```bash
node setup.mjs
```

It will:

1. Open a browser so you can log in to Cloudflare.
2. Create a KV namespace (`sermon-gate-members`) to hold the member list.
3. Create three secrets — `FEED_SECRET`, `ADMIN_SECRET` and `SHARED_KEY` —
   and write the namespace id into `wrangler.toml`. (`SHARED_KEY` is the
   one that matters — it is the password in the member link.)
4. Deploy the Worker and print its URL.
5. Print **the one link your members will use**.

**Copy the Worker URL.** It looks like:

```
https://sermons.abc123xyz.workers.dev
```

---

## Step 2b — Already deployed an older version? (the rename)

Earlier versions of this package named the Worker **`sermon-gate`**. The
current one calls it **`sermons`**, so the address reads
`sermons.<subdomain>.workers.dev` instead of `sermon-gate.<subdomain>.workers.dev`.

If you already ran setup with an older copy, you have a `sermon-gate` worker
and a `sermon-gate-members` KV namespace in your account. That is fine:

- **The KV namespace is reused.** The title is deliberately unchanged, so
  your member list carries over. Do not delete it.
- **The old worker is replaced** by the new deploy. Cloudflare keeps the old
  script around; you can remove it in the dashboard if you want
  (**Workers & Pages → sermon-gate → Delete**).

Nothing else changes. If the old worker was never deployed, skip this.

---

## Step 3 — Point the Worker at itself

Open `wrangler.toml` and replace the placeholder:

```toml
[vars]
PUBLIC_BASE = "https://sermons.abc123xyz.workers.dev"
```

Then deploy again:

```bash
npx wrangler deploy
```

---

## Step 4 — Put the feed and cover art in the bucket

The Worker reads `feed.xml` and `cover.jpg` from the bucket root. The audio
files are already there.

```bash
# if you need a fresh copy of the feed
curl -o feed.xml https://pub-e0671bc100674681b486cc94de5cf8bf.r2.dev/feed.xml

npx wrangler r2 object put my-church-sermons/feed.xml --file feed.xml
npx wrangler r2 object put my-church-sermons/cover.jpg --file cover.jpg
```

---

## Step 5 — ⚠️ Close the public door

**This is the step people forget. Until it is done, nothing is actually
restricted** — the old `r2.dev` address still serves every file to anyone.

In the Cloudflare dashboard:

> **R2 → my-church-sermons → Settings → Public Development URL → Disable**

Then check it worked:

**On Windows PowerShell**, `curl` is an alias for `Invoke-WebRequest`, so the
`-o` / `-w` flags do not work. Use `curl.exe` instead:

```powershell
curl.exe -s -o NUL -w "%{http_code}`n" https://pub-e0671bc100674681b486cc94de5cf8bf.r2.dev/feed.xml
```

Or, without curl at all:

```powershell
try { (Invoke-WebRequest -Uri "https://pub-e0671bc100674681b486cc94de5cf8bf.r2.dev/feed.xml").StatusCode }
catch { $_.Exception.Response.StatusCode.value__ }
```

It must print `403` or `404` — **not** `200`.

> **Status as of 5 Dec 2026: this is CLOSED.** I checked live: the public
> development URL now answers `401` and serves no feed content, so the R2
> back door is shut. The Worker refuses without a member link (`403`), the
> raw `workers.dev` hostname answers `404`, and every enclosure URL in the
> feed is percent-encoded and individually signed.
>
> It was still open on 23 Nov 2026 — if you are reading an older copy of
> this README, the warning below still applies to that version.

---

## Step 6 — Register your members

> **Note on the shared key.** Cloudflare never shows a secret's value again
> after you set it — not in wrangler, not in the dashboard. So
> `setup-domain.mjs` keeps a copy in `.secrets.local.json` (gitignored)
> purely so `node members.mjs link` can print the URL later. Re-running
> setup **reuses** that key rather than rotating it, so links you have
> already shared keep working.
>
> If you ever need the key again and the file is gone, you can set a new
> one — but that invalidates every link members already have.

```bash
node members.mjs add you@example.com "Your Name"
node members.mjs add pastor@example.com "Pastor Taiwo"
node members.mjs list
```

Many at once — make a file called `members.json`:

```json
{
  "name@example.com": { "name": "Full Name" },
  "other@example.com": { "name": "Another Person" }
}
```

```bash
node members.mjs import members.json
```

A plain array of emails works too: `["a@example.com", "b@example.com"]`.

### What a member actually sees

1. They open `https://sermons.winnersrva.org/`.
2. They type their church email and press **Get my feed link**.
3. The page shows them **one** link, plus a **"Browse the sermons on the
   web"** button.
4. They can copy that one link into Pocket Casts, **or** press the browse
   button and listen right there on the page — every sermon listed with its
   date and a play button, no app needed.

Neither page is public. Without the key, both return 403.

### Running the tests

```powershell
node test/run.mjs              # 82 - the Worker logic
python test/browser.py         # 29 - per-member mode, in a real browser
python test/browser_shared.py  # 34 - shared mode, in a real browser
python test/browser_playback.py# 13 - real MP3, proves it actually plays
node test/live-browser.mjs     # 19 - the DEPLOYED site, in real Chrome
```

The browser tests need Python with Playwright and a Chromium install. If you
do not have them, the first test still runs and covers the important parts.
`test/browser_launch.py` finds a Chromium for them: Playwright's own build
first, then Edge, then Chrome, so the suites run even if the separate
Playwright headless-shell download was blocked.

`test/live-browser.mjs` is different from the rest: it points at the **live**
site, opens it in real Chrome (no Playwright needed - it drives Chrome over
the DevTools protocol), and checks that an episode plays, that the seek bar
moves, and that the server answers `206` and `416` correctly. It reads the
key from `.secrets.local.json`.

---

## Step 6b — Check the archive is wired in

```powershell
node check-archive.mjs
```

It prints one line per piece of the browsable archive and exits `0` if
everything is in place. Run it after any edit to `src/index.js`.

---

## Step 7 — Share the link

> **Shortcut.** Once the custom domain is live, `node finish.mjs` does the
> last steps in one go:
>
> ```powershell
> node finish.mjs
> ```
>
> It deploys with `workers_dev = false`, then closes the raw workers.dev
> hostname through the Cloudflare API and checks that it really stopped
> answering. (Setting `workers_dev = false` on its own is not enough — a
> plain deploy leaves the hostname open.) It then checks whether the R2
> public URL is still open, and prints the member link. Safe to run more
> than once.

```bash
node members.mjs link
```

It prints the one URL. It reads `PUBLIC_BASE` from `wrangler.toml` and asks
Cloudflare for `SHARED_KEY` on its own, so normally it just works.

If it cannot reach Cloudflare, set them by hand:

```powershell
# PowerShell
$env:PUBLIC_BASE = "https://sermons.abc123xyz.workers.dev"
$env:SHARED_KEY = "<the value from: npx wrangler secret list>"
node members.mjs link
```

### How a member adds it to Pocket Casts

1. Open the portal (`https://sermons.abc123xyz.workers.dev/`) and type
   their email. They get the link.
2. In Pocket Casts: **Podcasts** tab → tap the search bar → paste the link.
3. Open the podcast that appears → tap **Follow**.

The podcast will show up as **"Winners Richmond Sermons (Members)"**. That
name is deliberate — see "Why the name has (Members) in it" below.

> **Tip:** if you would rather not hand out the raw feed URL, submit it once
> at https://pocketcasts.com/submit and tick **Private**. You get back a
> short `pocketcasts.com/follow/...` link that is easier to send to people.
> Tick Private so it never shows up in search results.

### Why the name has "(Members)" in it

Pocket Casts keeps a directory of shows, and when you paste a feed URL it
checks whether that feed is a **duplicate** of a listing it already knows
about. The check compares four things: **Title, Author, Website URL and
Thumbnail URL**.

Your old public feed is titled "Winners Richmond Sermons" by "Winners Church
Richmond". If the gated feed kept exactly the same name and author, Pocket
Casts could match your private feed to the *public* one and open that
instead — and the member would be listening to the public feed, which has no
key and no audio.

So the Worker gives the gated feed its own identity:

| | old public feed | new gated feed |
|---|---|---|
| Title | Winners Richmond Sermons | Winners Richmond Sermons **(Members)** |
| Author | Winners Church Richmond | Winners Church Richmond **- Members** |
| Website | r2.dev address | the Worker address |
| Artwork | r2.dev address | the Worker address |

Four fields, all different — so it can only ever match itself.

### Do I need a custom domain?

**No.** The Worker runs on a `workers.dev` address that Cloudflare gives you
automatically:

```
https://sermons.<your-account>.workers.dev
```

That is a real, public HTTPS address that works in any podcast app. You do
not need a domain, and you do not need to change any DNS.

**Optionally, you can get a church-branded domain instead.** `winnersrva.org`
is available (verified against the PIR registry on 23 Nov 2026) and costs
about **$8.50 for the first year, $11.20/year after**, through Cloudflare
Registrar — which sells at wholesale cost with no markup. `.com` is also
available if you prefer it.

With your own domain, the podcast gets `sermons.winnersrva.org` as a
**custom domain on this Worker only**, and every other worker keeps its
current hostname. The church website on A2 Hosting is not involved at all.

`.org` is the better fit for a church and it has **no nonprofit restriction**
— PIR's own FAQ says anyone may register a `.org` domain. See
`BUYING-THE-DOMAIN.md` for the full `.org` vs `.com` comparison.

**This is the recommended path** if you want the podcast to carry the church's
name without touching your personal projects. Full instructions are in
`BUYING-THE-DOMAIN.md`.

### How the address is put together

```
https://sermons.winnersrva.workers.dev
       ^^^^^^^ ^^^^^^^^^^ ^^^^^^^^^^^
       worker   account    Cloudflare
       name    subdomain
```

The **worker name** is per-Worker — it comes from `name = "sermons"` in
`wrangler.toml`. You can change it freely.

The **account subdomain** is per-*account* — every Worker in your Cloudflare
account shares it. It is set in the dashboard:

> **Workers & Pages → Change** next to *Your subdomain*

So if you want `sermons.winnersrva.workers.dev`, change the account
subdomain to `winnersrva`.

> ### ⚠️ Changing the account subdomain changes every worker's hostname
>
> It is not a per-worker setting — Cloudflare stores one subdomain value for
> the whole account. After the change:
>
> | Worker | Before | After |
> |---|---|---|
> | this one | `sermons.leyesapps.workers.dev` | `sermons.winnersrva.workers.dev` |
> | the Bible app | `bible-app.leyesapps.workers.dev` | `bible-app.winnersrva.workers.dev` |
>
> The old URLs **stop working** — Cloudflare does not keep them as aliases or
> redirects.
>
> **But the apps themselves do not change.** Same code, same Google Play
> listing, same users, same data. Only the hostname string moves.
>
> **What you have to update afterwards — three places, all one-liners:**
>
> 1. `wordupbibleapp.pages.dev` — the "Read in the browser" button and the
>    "Web app" footer link (2 occurrences, same URL).
> 2. Your portfolio's `assets/js/projects.js` — 2 Bible app URLs.
> 3. This Worker's `PUBLIC_BASE` in `wrangler.toml`.
>
> **What you do NOT have to update:** the Google Play listing. Its website
> field points at `wordupbibleapp.netlify.app` and its privacy policy at
> `bibleinafricanlanguages.netlify.app/privacy.html` — both Pages/Netlify
> addresses that a workers.dev subdomain change does not touch. The Play
> Store entry keeps working with no edits at all.
>
> The helper script `update-bible-app-link.ps1` (shipped alongside this
> package) does step 1 for you: it finds the store page, replaces the old
> hostname with the new one, and reports any other file still referencing
> it.
>
> If you would rather not change the account hostname at all, leave it as
> it is. `sermons.leyesapps.workers.dev` works perfectly well; members see
> the channel title "Winners Richmond Sermons (Members)" in their podcast
> app, never the URL.

---

## Everyday use

### Adding someone

```bash
node members.mjs add name@example.com "Full Name"
```

They visit the portal, type their email, and get the link.

### Removing someone

```bash
node members.mjs remove name@example.com
```

They can no longer obtain the link from the portal.

> **Important — read this once.** In the simple shared-link setup, removing
> someone stops them getting the link *from the portal*. It does **not** kill a
> link they already saved, because everyone shares the same one. In per-member
> mode it **does** kill their saved link, immediately. See "Going further" at
> the end of this file.

### The admin page — everyone and their links in one place

```
https://sermons.winnersrva.org/admin
```

Open that and sign in with the **admin password**. You get one row per member:

| | |
|---|---|
| their name and email | |
| their **browser** link | opens the archive with play buttons — with a **Copy** button |
| their **Pocket Casts** link | the `feed.xml` one — with a **Copy** button |
| **Remove member** | kills their access at once |

There is a form at the bottom to add a member. Everything on this page is
also reachable from the command line (`node members.mjs link`), but the page
is the quicker way to copy a link into a message.

**The admin password is the `ADMIN_SECRET` Worker secret.** Cloudflare never
shows it again, so a copy is kept in `.secrets.local.json` (gitignored) — look
for `ADMIN_SECRET` in that file.

If you ever lose it, set a new one:

```bash
npx wrangler secret put ADMIN_SECRET
```

then paste the new value back into `.secrets.local.json` so it is not lost
again.

> The password protects only the admin page and the admin API. It is **not**
> the member link — members never need it.

### Changing the key

**When to do this:** the link leaked, or someone should no longer have access.

**What it does:** every saved link stops working, for everybody at once.
There is no way to change it for one person only — that is the trade-off of
one shared link.

```bash
npx wrangler secret put SHARED_KEY
```

Paste in a new long random string, then press Enter twice. That is it.

**Then:** hand out the new link. Print it with:

```bash
node members.mjs link
```

> **Do not run `node setup-domain.mjs` after this.** It reuses the key it
> finds, so it will not undo your change. But if you ever delete
> `.secrets.local.json`, it would make a brand new key — and every member
> link would break at the same time.

**If you only want to remove one person** and you do not mind their saved
link still working, use `node members.mjs remove <email>` instead. That stops
them getting the link from the portal, without touching everyone else.

### Checking the feed is healthy

```bash
curl https://sermons.abc123xyz.workers.dev/api/health
```

---

## Keeping the feed up to date

The Worker reads `feed.xml` from the bucket **on every request**, so new
sermons appear automatically. Publishing a sermon is your existing one-click
process, plus one extra command because the bucket is no longer public:

1. Run your usual `.\upload.bat` (uploads the audio and regenerates
   `feed.xml` locally).
2. Push the new feed up:
   ```bash
   npx wrangler r2 object put my-church-sermons/feed.xml --file feed.xml
   ```

To make it genuinely one click, append that command to the end of
`upload.bat`.

---

## Running the tests

The tests run the real Worker code against a fake R2 and KV — they never
touch Cloudflare.

```bash
node test/run.mjs              # 82 checks - both modes, auth, tampering, revocation
python test/browser.py         # 29 checks - the portal in a real browser
python test/browser_shared.py  # 34 checks - the simple one-link flow
python test/browser_playback.py# 13 checks - a REAL mp3 plays in the browser
node test/live-browser.mjs     # 29 checks - the DEPLOYED site in real Chrome
```

The offline suites must all pass — 158 checks in total. They caught
several real bugs during development, including a signing mismatch that would
have locked every member out and a missing percent-encoding that broke every
audio URL.

The three Python suites drive a real Chromium through Playwright, so they
need `pip install playwright` and a Chromium build. `test/browser_launch.py`
picks the browser: Playwright's own build first, then Edge, then Chrome. That
keeps them runnable even when Playwright's separate headless-shell download
stalls or is blocked.

The playback test is the one that proves the audio actually plays. The
other browser tests use a text placeholder as the "audio file", which can
show that a file is **authorised** but not that a browser can **decode**
it. `browser_playback.py` makes a real 3-second MP3 with ffmpeg and checks
that Chromium loads it, plays it and can seek in it.

`test/live-browser.mjs` goes one step further and tests the **deployed**
Worker instead of a local mock, because a mock can only ever be as good as
the mock. It found the two range bugs the local tests could not see.

---

## Everyday commands

These are the only commands you need. Run them from this folder.

| I want to... | Do this |
|---|---|
| **Print the link to give members** | `node members.mjs link` |
| Add someone to the list | `node members.mjs add their@email.com "Name"` |
| Remove someone | `node members.mjs remove their@email.com` |
| See who is on the list | `node members.mjs list` |
| **Deploy a change / check everything** | `node finish.mjs` |
| Check the recordings page is wired in | `node check-archive.mjs` |
| Fix the address if it looks wrong | `node repair-config.mjs` |
| Change the key (locks out every saved link) | `npx wrangler secret put SHARED_KEY` |

`node finish.mjs` is the one to run after any change. It deploys, then
prints 5 checks with the expected result next to each one.

### What members get

One link. Opened in a browser it shows every sermon with its date, its
length and a play button. The same link is also given to Pocket Casts as
the feed URL.

```
  THE MEMBER LINK  -  this is what you hand out
  ─────────────────
  https://sermons.winnersrva.org/?k=THE_KEY
                                              └────┘
                                              the shared key

  FOR PODCAST APPS
  ───────────────
  https://sermons.winnersrva.org/feed.xml?k=THE_KEY
```

---

## Troubleshooting

**"That email is not on the members list."**
The address is not in KV. Add it with `node members.mjs add <email>`. Note
that KV can take up to a minute to reflect a change in another location.

**The feed loads but episodes will not play.**
The episode URLs are signed against the file names. If files were renamed in
the bucket, the feed must be regenerated to match.

**`r2 object put` says "bucket not found".**
The format is `bucket/key`. Use `my-church-sermons/feed.xml`.

**Members say the feed stopped updating.**
Pocket Casts refreshes private feeds on its own schedule. If a feed has been
inactive for three months, Pocket Casts may stop polling it — have them
remove the podcast and re-add it with the same link.

**I lost the key.**
`npx wrangler secret list` shows it. If not, rotate:
`npx wrangler secret put SHARED_KEY`.

**`node members.mjs link` says it needs PUBLIC_BASE and SHARED_KEY.**
Set them as environment variables (see Step 7) or just read the values from
`wrangler.toml` and `npx wrangler secret list`.

---

## Security notes

- **The `r2.dev` public URL must be disabled.** Step 5 is not optional.
- The feed link is a bearer credential — the key is the password. Do not post
  it publicly, and do not send it to anyone who is not on the member list.
- Because everyone shares one link, a leak affects everyone. Rotating
  `SHARED_KEY` is the fix, and it is one command.
- The admin API needs `ADMIN_SECRET`. Keep it out of shared documents.
- Episodes a member has already downloaded to their device cannot be recalled.
  That is true of every podcast platform.

---

## Going further: one link per person

If you later want to be able to revoke **one** person without affecting
anyone else, the Worker already supports it. Unset `SHARED_KEY` and the
Worker switches to per-member mode automatically: each member gets a unique
URL signed to their email, and removing them kills their link immediately.

Nothing else changes — same portal, same setup, same commands. Only
`SHARED_KEY` going away flips the behaviour.

---

## Files

| File | What it is |
|---|---|
| `src/index.js` | The Worker. The entire gate. |
| `wrangler.toml` | Config: bucket binding, KV binding, public URL. |
| `setup.mjs` | One-time setup. Run once. |
| `members.mjs` | Member management + show the link. |
| `test/run.mjs` | Logic tests, both modes (82 checks). |
| `test/browser.py` | Browser tests, per-member mode (29 checks). |
| `test/browser_shared.py` | Browser tests, simple mode (34 checks). |
| `test/browser_playback.py` | A real MP3 plays and seeks in a browser (13 checks). |
| `test/live-browser.mjs` | The DEPLOYED site in real Chrome (29 checks). |
| `test/browser_launch.py` | Finds a Chromium for the Python suites. |
| `test/serve.mjs` | Local server used by the browser tests. |
| `test/feed.xml` | A copy of the live feed, used by the tests. |
| `update.ps1` | One-click updater: copy → repair → deploy. |
| `.update-source-marker` | Marks the new package so the updater can find it. Never copied into the project. |
| `repair-config.mjs` | Fixes a `wrangler.toml` that still has the template placeholders. |
| `find-project.mjs` | Finds the real project folder, whichever you run from. |
| `check-archive.mjs` | Checks the archive page is wired up and the episodes render. |
| `finish.mjs` | Deploys, closes the raw workers.dev door, prints the member link. |
