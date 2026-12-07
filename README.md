# Winners Richmond Sermons — member site and podcast feed

> **Already set up? You are in the right place.** Skip to
> [Everyday commands](#everyday-commands) at the bottom. Everything else in
> this file is the full setup guide, for a fresh install or for reference.
>
> **Already deployed? To publish a code change:**
>
> ```powershell
> npx wrangler deploy
> node finish.mjs
> ```

Turns a publicly-reachable podcast into a **members-only** archive.

**The short version:** every member gets their **own** link, signed to their
own email address. Anyone not on the list cannot get one, cannot fetch the
feed, and cannot play a single episode. Remove someone and their link dies
at once — everybody else keeps working.

---

## Quick reference

```
  EVERY MEMBER HAS THEIR OWN LINK
  ─────────────────────────────
  https://sermons.winnersrva.org/?e=alice%40example.com&t=SIGNED_TOKEN
                                          └───────┘
                                          who it belongs to

  Opened in a browser, this shows every sermon with a play button.
  No app needed.

  FOR PODCAST APPS
  ───────────────
  https://sermons.winnersrva.org/feed.xml?e=alice%40example.com&t=SIGNED_TOKEN
```

**Print every member's own link any time:**

```powershell
node members.mjs link
```

**You never need to read a link.** The script prints them, each with a Copy
button on the admin page too.

| I want to... | Do this |
|---|---|
| Print every member's link | `node members.mjs link` |
| Add someone (prints their link too) | `node members.mjs add their@email.com "Name"` |
| Remove someone (kills their link at once) | `node members.mjs remove their@email.com` |
| See who is on the list | `node members.mjs list` |
| Open the admin page | `https://sermons.winnersrva.org/admin` |
| Deploy a change | `npx wrangler deploy` then `node finish.mjs` |
| Check everything still works | `node finish.mjs` (it prints the checks) |

**Two secrets exist:**

| Secret | What it is |
|---|---|
| `FEED_SECRET` | **Signs each member's personal link. This is the one that matters.** |
| `ADMIN_SECRET` | The admin-page password. You need it; nobody else does. |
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

There is no shared link any more. Each member's own link does three jobs at once:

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

Not recommended, but it is one command:

```powershell
npx wrangler secret put SHARED_KEY
```

Setting `SHARED_KEY` again puts the Worker straight back into shared mode,
where **every** member has the same URL — so one forward reaches everybody,
and removing someone from the list does not kill a link they already saved.

To go back the other way, delete it:

```powershell
npx wrangler secret delete SHARED_KEY
```

Every member then needs their own link again.

### The other two secrets

| Secret | What it does | Do you care? |
|---|---|---|
| `FEED_SECRET` | Signs the per-member links. | No — `setup-domain.mjs` sets it for you. |
| `ADMIN_SECRET` | The password for the admin page and the member API. | Yes — this is the one you type at `/admin`. |

**If you remember nothing else:** a member's link is signed to their own
email address, so it works for them and for nobody else. `FEED_SECRET` does
the signing; `ADMIN_SECRET` opens the admin page. Both are saved in
`.secrets.local.json` on your machine, because Cloudflare never shows a
secret's value again after it has been set.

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
        │  Worker signs a token for THAT email and hands it back
        ▼
   ┌──────────────────────────────────────────────┐
   │  https://sermons.winnersrva.org/            │
   │        feed.xml?e=<their email>&t=<token>    │
   └──────────────────────────────────────────────┘
        │
        │  pasted into Pocket Casts
        ▼
   the app fetches the feed, then each episode
   ─────────────────────────────────────────────────
        │  every episode URL carries its OWN signature
        ▼
   ┌──────────────────────────────────────────────┐
   │  Worker checks the signature, then streams   │
   │  the file from R2                           │
   └──────────────────────────────────────────────┘

   unregistered person:
   ✘ portal says "that email is not on the list"
   ✘ without a valid token, the feed returns 403
   ✘ the audio URLs return 403 without a valid token

   removed member:
   ✘ their link stops working the moment they leave the list
   ✔ everybody else's link keeps working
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
signed link:

| | What it is | Good for |
|---|---|---|
| **The member link** | `https://sermons.winnersrva.org/?e=<email>&t=<token>` | **Listening on the website** |
| **The feed** | `https://sermons.winnersrva.org/feed.xml?e=<email>&t=<token>` | Pocket Casts and other podcast apps |

**The member link is the one you hand out.** Open it in any browser and the
recordings are right there — every sermon listed with its date, its length
and a **play button on the page**. No app needed, no sign-in screen. This is
the old public page, kept alive behind the member's own link. There is
deliberately no download link — see *Listening, not downloading* below.

The portal shows members both links, clearly labelled:

- *Your link to the sermons* — the browser link, with a big **Open the
  sermons now** button
- *Or subscribe in Pocket Casts* — the RSS feed, for the app

Both pages are protected the same way. No token, you get the sign-in form
instead of the recordings (and 403 on the feed and the audio). The audio
URLs on the page are signed per file, exactly like the ones in the feed, so
an episode link cannot be edited to point at a different file.

### The routes

| Route | What it does | Needs |
|---|---|---|
| `/` | The sign-in form — **or the recordings, if the member's link is in the URL** | nothing / the member's link |
| `/feed.xml?e=<email>&t=<token>` | The RSS feed for podcast apps | the member's link |
| `/archive?e=<email>&t=<token>` | The browsable episode list (same as `/` with a link) | the member's link |
| `/audio/<file>?e=<email>&t=<token>` | One audio file (supports Range / seeking) | the member's link |
| `/admin` | The admin page: every member, their links, add and remove | the admin password |
| `/api/health` | A small JSON status check | nothing |

In shared mode the token is replaced by a single `?k=<key>` query parameter.

### How seeking works (Range requests)

Sermons run from 2 MB to 128 MB, so a player never downloads the whole file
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

- Anyone who has the member's link can still save the bytes with any HTTP
  client — `curl`, a browser's network tab, a download manager.
- A podcast app **has** to download the file to play it. That is what a
  podcast is. Pocket Casts will cache the audio on the phone like any
  other podcast.

The real protection is the link itself: it is signed to one person, so
revoking access means removing them from the list. Their saved link stops
working at once and nobody else is affected.

---

## What you need

- Your existing Cloudflare account (the R2 bucket is already in it)
- Node.js 18+ on your machine
- About 15 minutes

**No domain. No DNS change. No email service. No database. No accounts.**

---

## Step 1 — Get the files

> **If you keep this folder in OneDrive** (or Dropbox, iCloud, Google Drive),
> right-click the `sermons-gate` folder → **OneDrive → Always keep on this
> device** for the `node_modules` and `.wrangler` subfolders if they appear.
> Cloud sync clients lock files while they are being written, and that can
> make wrangler fail with a confusing "file not found" error. The source
> files themselves are fine to sync — only the generated folders matter.

You have this folder:

```
sermons-gate/
  src/index.js      the Worker (the whole gate)
  wrangler.toml     configuration
  setup.mjs         one-time setup
  members.mjs       add / remove / list members, show the link
  test/             the test suite
```

Open a terminal in this folder.

---

## Step 1b — Already set this up before? Just run the updater

> **Current situation (7 December 2026).** There is no update package on this
> machine. The last one held code from 1 December, and it was archived to
> `Minimax\_archive\sermon-gate-source-20261201\` on 5 December because the
> folder sat *inside* the live project — where `update.ps1` could have found
> it and deployed old code over the new. So `.\update.ps1` will now say
> **"Could not find the new files"**, and that is the intended, safe
> behaviour, not a fault.
>
> Until a fresh package is unzipped somewhere with its own
> `.update-source-marker`, **deploy changes directly from this folder**:
>
> ```powershell
> cd "C:\Users\leyea\OneDrive\Documents\Vibe Coding\Minimax\sermons-gate"
> npx wrangler deploy
> node finish.mjs
> ```
>
> `finish.mjs` closes the raw `workers.dev` door afterwards, which
> `wrangler deploy` on its own leaves open.

The rest of this section describes the updater, for when a new package does
arrive.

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
> 3. set `FEED_SECRET` and `ADMIN_SECRET`
> 4. attach `sermons.winnersrva.org` as a Custom Domain on the Worker
> 5. write `PUBLIC_BASE` and `workers_dev = false` into `wrangler.toml`
> 6. deploy
>
> **About the secrets:** if this is your first run it makes brand new random
> values. If you already have some saved in `.secrets.local.json` it
> **reuses** them — it never rotates a secret you already handed out. If
> `SHARED_KEY` is in that file, it is left **unset** on the Worker, which is
> what keeps the gate in per-member mode.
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
3. Create the secrets — `FEED_SECRET` and `ADMIN_SECRET` — and write the
   namespace id into `wrangler.toml`. (`FEED_SECRET` signs each member's
   personal link; `ADMIN_SECRET` is the admin-page password.)
4. Deploy the Worker and print its URL.
5. Save a copy of the secrets in `.secrets.local.json` — Cloudflare never
   shows a secret's value again, so this is the only copy you will have.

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

The feed template is **built**, not downloaded. It is generated from the MP3s
in `C:\sermon-podcast\audio\` by `scripts\build_feed.py` and pushed to R2
with rclone:

```bash
cd C:\sermon-podcast
python scripts\build_feed.py --audio-dir .\audio --output-dir .\build ...
rclone copy .\build r2:my-church-sermons --metadata
```

The full sequence, including uploading the audio, is in
[Keeping the feed up to date](#keeping-the-feed-up-to-date).

> **Do not try to `curl` the feed from the bucket.** The public development
> URL is closed and answers `401`, so a download from it saves an error page
> rather than the feed. The bucket is private by design.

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

> **Status as of 7 Dec 2026: this is CLOSED.** I checked live: the public
> development URL now answers `401` and serves no feed content, so the R2
> back door is shut. The Worker refuses without a member link (`403`), the
> raw `workers.dev` hostname answers `404`, preview URLs are disabled, and
> every enclosure URL in the feed is percent-encoded and individually signed.
>
> It was still open on 23 Nov 2026 — if you are reading an older copy of
> this README, the warning below still applies to that version.

---

## Step 6 — Register your members

> **Note on the secrets.** Cloudflare never shows a secret's value again
> after you set it — not in wrangler, not in the dashboard. So
> `setup-domain.mjs` keeps a copy in `.secrets.local.json` (gitignored)
> purely so `node members.mjs link` can print the links later. Re-running
> setup **reuses** those secrets rather than rotating them, so links you have
> already shared keep working.
>
> If you ever need one again and the file is gone, you can set a new one —
> but rotating `FEED_SECRET` invalidates every link members already have.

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
3. The page shows them **their** links, plus a **"Browse the sermons on the
   web"** button.
4. They can copy the feed link into Pocket Casts, **or** press the browse
   button and listen right there on the page — every sermon listed with its
   date and a play button, no app needed.

Neither page is public. Without a valid link, the feed returns 403 and the
archive shows the sign-in form instead of the recordings.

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
> npx wrangler deploy
> node finish.mjs
> ```
>
> The deploy publishes the code; `finish.mjs` then closes the raw
> workers.dev hostname through the Cloudflare API and checks that it really
> stopped answering. (Setting `workers_dev = false` on its own is not
> enough — a plain deploy leaves the hostname open.) It then checks whether
> the R2 public URL is still open. Safe to run more than once.

```bash
node members.mjs link
```

It prints **every member's own link** — the browser link and the Pocket
Casts link, for each person. It mints them from the member list, so it
needs no secret of its own.

### How a member adds it to Pocket Casts

1. Open the portal (`https://sermons.winnersrva.org/`) and type
   their email. They get their link.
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

> **Important — read this once.** This gate runs in **per-member mode**, so
> removing someone kills the link they have **already saved**, immediately —
> and only theirs. Everybody else's link keeps working. See
> [Why one link per person](#why-one-link-per-person) at the end of this
> file.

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

### Changing the signing key

**When to do this:** the signing key leaked, or every link has to be
invalidated at once.

**What it does:** every saved link stops working, for everybody at once.
This gate is in per-member mode, so the everyday way to revoke somebody is
to remove them from the list — which kills only their link.

```bash
npx wrangler secret put FEED_SECRET
```

Paste in a new long random string, then press Enter twice. That is it.

**Then:** everybody needs a new link. Print them with:

```bash
node members.mjs link
```

> **Do not delete `.secrets.local.json`.** It holds the only copy of
> `FEED_SECRET` you will ever have — Cloudflare never shows it again. If it
> is gone, `setup-domain.mjs` will make a brand new one and every member
> link will break at the same time. (It now stops and asks rather than
> doing it quietly — see the `setup-domain.mjs` guard.)

**If you only want to remove one person**, use
`node members.mjs remove <email>`. In this mode that kills their saved link
too, and leaves everybody else's alone.

### Checking the feed is healthy

```bash
curl https://sermons.winnersrva.org/api/health
```

Expect `"mode": "per-member"`, `"memberCount"` to match your list, and
`"sharedKeySet": false`.

---

## Keeping the feed up to date

The Worker reads `feed.xml` from the bucket **on every request**, so new
sermons appear automatically — and **publishing a sermon does not need a
deploy**. The audio and the feed live in R2; the Worker is only the gate.

The sermon audio lives in its own folder, `C:\sermon-podcast`. That is where
the MP3s, the feed builder and the upload script are.

### Publishing a new sermon

**1. Drop the MP3 into the audio folder**

```
C:\sermon-podcast\audio\Pastor Taiwo Okegbenro. Sunday, December 6th, 2026.mp3
```

The filename is parsed for the date and the speaker. `Sunday Service`,
`Midweek Service`, `Praise & Worship` and so on are worked out from the date
and the words in the name.

**2. Build the feed**

```powershell
cd C:\sermon-podcast
python scripts\build_feed.py --audio-dir .\audio --output-dir .\build `
  --base-url "https://pub-e0671bc100674681b486cc94de5cf8bf.r2.dev" `
  --podcast-title "Winners Richmond Sermons" `
  --podcast-description "Sermons from Winners Church, Richmond." `
  --author "Winners Church Richmond" --cover-art cover.jpg
```

This writes `build\feed.xml`, `build\index.html` and `build\manifest.json`.

**3. Upload the AUDIO first, then the feed**

```powershell
cd C:\sermon-podcast
rclone copy .\audio r2:my-church-sermons\audio --metadata
rclone copy .\build r2:my-church-sermons --metadata
```

> **Order matters.** Upload the audio *before* the feed. If the feed goes
> first, it points at a file that is not there yet, and that episode is a
> 404 until the upload finishes.

**4. Check it**

```powershell
curl.exe -s "https://sermons.winnersrva.org/api/health"
```

The episode count in the feed goes up by one. Podcast apps pick it up on
their next refresh — usually within an hour.

### Or just double-click `upload.bat`

`C:\sermon-podcast\upload.bat` does all three steps. It is the one-click
version and it works the same way. It ends with a `pause`, so run it from a
terminal if you do not want to press a key.

> **Note on `--base-url`.** It still points at the R2 public URL even though
> that URL is closed and answers 401. That is deliberate: the Worker
> rewrites every enclosure URL to point back through the gate
> (`https://sermons.winnersrva.org/audio/…?e=…&t=…`), so the address baked
> into the template is never the one a member ends up using. The bucket
> stays private.

### Rollback

The previous feed is kept in `C:\sermon-podcast\backups\`. Copy one back over
`build\feed.xml` and re-run the `rclone copy .\build` step. Keep backups
**out** of the `build\` folder — `upload.bat` copies everything in `build\` to
R2, so a backup left in there would be uploaded as a stray object.

### Changing a title

The feed builder gives every episode a generic title from its filename and
date. To use a real sermon title, add a row to `C:\sermon-podcast\episodes.csv`:

```csv
filename,title,speaker,date,scripture,description
"Pastor Taiwo Okegbenro. Sunday, December 6th, 2026.mp3","Understanding the Prophetic Dimension of Scriptures",Pastor Taiwo Okegbenro,2026-12-06,Isaiah 25:6-8,""
```

The filename must match exactly. Re-run steps 2 and 3 afterwards.

---

## Running the tests

The tests run the real Worker code against a fake R2 and KV — they never
touch Cloudflare.

```bash
node test/run.mjs              # 87 checks - both modes, auth, tampering, revocation
python test/browser.py         # 29 checks - the portal in a real browser
python test/browser_shared.py  # 34 checks - the simple one-link flow
python test/browser_playback.py# 13 checks - a REAL mp3 plays in the browser
node test/live-browser.mjs     # 29 checks - the DEPLOYED site in real Chrome
```

The offline suites must all pass — 163 checks in total. They caught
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
| **Print every member's link** | `node members.mjs link` |
| Add someone to the list | `node members.mjs add their@email.com "Name"` |
| Remove someone | `node members.mjs remove their@email.com` |
| See who is on the list | `node members.mjs list` |
| **Deploy a change** | `npx wrangler deploy` then `node finish.mjs` |
| Check everything still works | `node finish.mjs` (it prints the checks) |
| Open the admin page | `https://sermons.winnersrva.org/admin` |
| Publish a new sermon | see [Keeping the feed up to date](#keeping-the-feed-up-to-date) |
| Check the recordings page is wired in | `node check-archive.mjs` |
| Fix the address if it looks wrong | `node repair-config.mjs` |
| Rotate the signing key (locks out every saved link) | `npx wrangler secret put FEED_SECRET` |

**Deploying takes two commands.** `npx wrangler deploy` publishes the code;
`node finish.mjs` then closes the raw `workers.dev` door, which the deploy
leaves open, and prints the checks with the expected result next to each one.

> **`npx wrangler secret put FEED_SECRET` is the "lock everybody out" button.**
> It invalidates every saved link at once. The usual way to revoke one
> person is `node members.mjs remove their@email.com`, which leaves
> everybody else alone.

### What members get

Two links, both signed to them personally. Opened in a browser, the first
shows every sermon with its date, its length and a play button. The second
is the feed URL for Pocket Casts.

```
  THEIR LINK  -  signed to one person
  ────────────────────────────────
  https://sermons.winnersrva.org/?e=alice%40example.com&t=SIGNED_TOKEN
                                          └───────┘
                                          who it belongs to

  FOR PODCAST APPS
  ───────────────
  https://sermons.winnersrva.org/feed.xml?e=alice%40example.com&t=SIGNED_TOKEN
```

They can also just type their own email at `https://sermons.winnersrva.org`
and get a fresh link whenever they need one — no need for you to send it
again.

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

**I lost the admin password.**
`ADMIN_SECRET` is a Worker secret, and Cloudflare never shows its value
again. The copy on this machine is in `.secrets.local.json`. If that is gone
too, set a new one:
`npx wrangler secret put ADMIN_SECRET`, then paste the new value into
`.secrets.local.json` so it is not lost again.

**`node members.mjs link` says it needs PUBLIC_BASE and SHARED_KEY.**
Those are only needed in **shared** mode. This gate runs in per-member mode,
so `link` mints each person's own link straight from the member list and
needs neither. If you see that message, `SHARED_KEY` is set on the Worker —
see [Going back to one shared link](#going-back-to-one-shared-link).

---

## Security notes

- **The `r2.dev` public URL must be disabled.** Step 5 is not optional. It
  is disabled — it answers 401 — and it must stay that way.
- **The raw `workers.dev` hostname must stay closed.** `workers_dev = false`
  in `wrangler.toml` does **not** close it; wrangler reads the flag and
  leaves the hostname answering. `node finish.mjs` closes it through the
  Cloudflare API after every deploy. Run it every time.
- **Preview URLs are off** (`preview_urls = false`). They are public random
  addresses that bypass the custom domain, and a members-only gate has no
  use for them.
- A member's link is a bearer credential — treat it like a password. Do not
  post it publicly, and do not send it to anyone who is not on the member
  list.
- A leak affects **one** person, not everybody: each link is signed to one
  email. Removing them from the list kills their link and leaves the others
  alone.
- The admin page needs `ADMIN_SECRET`. Keep it out of shared documents and
  out of the git repository — `.secrets.local.json` is gitignored for a
  reason.
- Episodes a member has already downloaded to their device cannot be recalled.
  That is true of every podcast platform.

---

## Why one link per person

**This gate runs in per-member mode**, and that is the right default for a
members-only podcast. One shared URL has a problem that does not show up
until it matters: every member holds the *same* credential, so

- you cannot revoke one person without locking everybody out, and
- one leaked link leaks every sermon to whoever found it.

With one link per person, a link is signed to an email address. Removing
somebody from the list kills **their** link and nobody else's. A leaked
link costs you one member, not the whole congregation.

Going back to one shared link is still one command — see
[Going back to one shared link](#going-back-to-one-shared-link) above — but
it is a downgrade, so the live Worker is in per-member mode.

---

## Where everything lives

Three folders, three jobs:

```
Vibe Coding\Minimax\
  sermons-gate\        <- THIS project: the Worker, the member list,
                           the tests. The one with wrangler.toml.
  _archive\            <- old packages, kept but not touched by any script
    sermon-gate-package-20261124\
    sermon-gate-source-20261201\

C:\sermon-podcast\     <- the audio and the feed builder
  audio\               <- the MP3s
  build\               <- the generated feed.xml, index.html, manifest.json
  backups\             <- previous feed.xml files
  scripts\build_feed.py
  upload.bat
```

**There is no update package in the project folder.** It was archived on
5 December because `update.ps1` finds packages by walking subfolders, and a
package sitting inside the live project meant the updater could deploy
1 December code over the current code. `update.ps1` will say "Could not find
the new files" until a fresh package is unzipped — that is deliberate.

Until then, deploy from the project folder:

```powershell
cd "C:\Users\leyea\OneDrive\Documents\Vibe Coding\Minimax\sermons-gate"
npx wrangler deploy
node finish.mjs
```

The project is a **git repository** (since 5 December). `git log` shows the
history; the working tree was clean after the 7 December commits.

---

## Files

| File | What it is |
|---|---|
| `src/index.js` | The Worker. The entire gate. |
| `wrangler.toml` | Config: bucket binding, KV binding, public URL, `workers_dev = false`, `preview_urls = false`. |
| `setup.mjs` | One-time setup. Run once. |
| `members.mjs` | Member management + print each member's own link. |
| `test/run.mjs` | Logic tests, both modes (87 checks). |
| `test/browser.py` | Browser tests, per-member mode (29 checks). |
| `test/browser_shared.py` | Browser tests, simple mode (34 checks). |
| `test/browser_playback.py` | A real MP3 plays and seeks in a browser (13 checks). |
| `test/live-browser.mjs` | The DEPLOYED site in real Chrome (29 checks). |
| `test/browser_launch.py` | Finds a Chromium for the Python suites. |
| `test/serve.mjs` | Local server used by the browser tests. |
| `test/feed.xml` | A copy of the live feed, used by the tests. |
| `update.ps1` | One-click updater: copy → repair → deploy. Needs a package folder to work. |
| `repair-config.mjs` | Fixes a `wrangler.toml` that still has the template placeholders. |
| `find-project.mjs` | Finds the real project folder, whichever you run from. |
| `check-archive.mjs` | Checks the archive page is wired up and the episodes render. |
| `finish.mjs` | Closes the raw workers.dev door and prints the checks. Does **not** deploy. |
