# What changes, and what doesn't

A plain-English map of the subdomain rename, prepared 23 November 2026.

> **Update, 7 December 2026.** Three things changed since the last note.
>
> **1. The 6 December sermon is published.** The feed has **122** episodes
> (it had 121). The audio was uploaded to R2 and the feed was rebuilt — no
> Worker deploy was needed, because the Worker reads `feed.xml` from R2 on
> every request. Verified live: the episode streams, a partial request
> answers 206, a range past the end answers 416, and the archive page shows
> 122 cards.
>
> **2. The archive page was showing raw XML entities.** A title with an
> ampersand is stored in the feed as `Praise &amp; Worship`. The archive
> page read that raw text and then escaped it for HTML, so members saw
> `Praise &amp; Worship` on the page — the entity, as literal text. Three
> episodes were affected. Fixed by decoding the XML entities before the HTML
> escape, with a regression check that fails without the fix.
>
> **3. Preview URLs are now disabled** (`preview_urls = false`). They are
> public random addresses that bypass the custom domain, and a members-only
> gate has no use for them.
>
> Also worth knowing: the project is now a **git repository** (since
> 5 December), and `update.ps1` can no longer find an update package —
> the last one was archived because it sat inside the live project, where
> the updater could have deployed old code over the new. Deploy changes
> directly from the project folder instead:
> `npx wrangler deploy` then `node finish.mjs`.
>
> The rest of this document is kept as it was written on 23 November;
> treat the warnings as history.

> **Update, 5 December 2026 — the bypass described below is closed.** The R2
> public development URL now answers `401` and serves no feed content, and the
> raw `workers.dev` hostname answers `404`. The Worker is also in per-member
> mode (since 1 December), so every member gets a link signed to their own
> email rather than one shared key. The rest of this document is kept as it
> was written on 23 November; treat the warnings as history.

---

## ⚠️ Read this part first — there is a live bypass right now

The Worker gate is deployed and working, but **it is not actually protecting
the audio yet**, because the R2 public development URL is still open.

I checked it live on 23 November 2026:

```
https://pub-e0671bc100674681b486cc94de5cf8bf.r2.dev/feed.xml   →  200 (serves the full feed)
```

and the audio files download directly from R2 with no key at all:

```
https://pub-e0671bc100674681b486cc94de5cf8bf.r2.dev/audio/2026_11_08_Pastor%20Godwin%20Delaney.mp3
   →  206 Partial Content, audio/mpeg, no key required
```

Meanwhile the gate itself correctly refuses the same file:

```
https://sermon-gate.leyesapps.workers.dev/audio/2026_11_08_Pastor%20Godwin%20Delaney.mp3
   →  403 Forbidden
```

So right now: **the Worker is doing its job, but the back door is still
open.** Anyone with the old public URL can still get every sermon, and that
URL is already sitting in the live feed that Pocket Casts and anyone else
is using.

**Fixing this is one click, and it is unrelated to the subdomain rename:**

> R2 → `my-church-sermons` → Settings → **Public Development URL → Disable**

Then confirm:

```powershell
curl -o NUL -w "%{http_code}" https://pub-e0671bc100674681b486cc94de5cf8bf.r2.dev/feed.xml
# must be 403 or 404 — NOT 200
```

**Do this first, before anything else in this document.** The rename is
cosmetic; this is the actual access control.

---

## ✅ DECISION: the domain route was taken

You bought **`winnersrva.org`** on 23 Nov 2026. So the account subdomain
stays `leyesapps` and **nothing in your account moves at all** — not the
Bible app, not the Pages projects, not the Netlify sites.

This document originally described changing the account subdomain, which
would have moved every worker's hostname. That is no longer the plan. The
plan now is a **custom domain on the `sermons` Worker only**:

```
sermons.winnersrva.org
```

Everything below about the old subdomain path is kept for reference, but
**the only things you actually need to do now are:**

```
[ ] 1. Add the zone → Cloudflare dashboard → Onboard a domain
[ ] 2. Disable the R2 Public Development URL   ← the real lock-down
[ ] 3. node setup-domain.mjs                    (attaches the domain,
[ ]                                             sets secrets, deploys)
[ ] 4. node members.mjs add / list / link
[ ] 5. Test in Pocket Casts
```

See `BUYING-THE-DOMAIN.md` for the full walkthrough.

---

## The short version (for reference: the subdomain path, no longer needed)

**One setting changes.** Everything else stays exactly where it is.

Right now your Cloudflare account has a single "your subdomain" setting set to
`leyesapps`. Every Worker address in your account is built from it:

```
https://<worker-name>.<your-subdomain>.workers.dev
```

Change that setting to `winnersrva` and Cloudflare rebuilds the hostnames.

---

## The before and after, in full

### Cloudflare Workers (2 of them — these are the only ones affected)

| Worker | Now | After the change | What actually changes |
|---|---|---|---|
| **Sermon podcast** | `sermon-gate.leyesapps.workers.dev` | `sermons.winnersrva.workers.dev` | Hostname only. Also renamed from `sermon-gate` to `sermons`. |
| **Bible app** | `bible-app.leyesapps.workers.dev` | `bible-app.winnersrva.workers.dev` | Hostname only. |

**The Bible app is not being modified in any way.** Same code, same D1 database,
same static assets, same Google Play listing, same users, same data. The
application does not know or care what its hostname is — it is served from the
same worker script either way.

### Cloudflare Pages (2 of them — NOT affected)

| Project | Address | Affected? |
|---|---|---|
| Bible app store page | `wordupbibleapp.pages.dev` | ❌ No |
| Portfolio | `portfolio.pages.dev` | ❌ No |

Pages projects have their own hostname, independent of the workers.dev
subdomain. They do not move.

### Netlify (not Cloudflare — never affected)

| Site | Address |
|---|---|
| Portfolio (live) | `leye-ajibola.netlify.app` |
| Bible app mirror | `wordupbibleapp.netlify.app` |
| Bible app privacy policy | `bibleinafricanlanguages.netlify.app/privacy.html` |

### Your R2 bucket — NOT affected

`my-church-sermons` and the public development URL
`pub-e0671bc100674681b486cc94de5cf8bf.r2.dev` are unchanged by this. (You
will still want to disable the public development URL separately, for a
different reason — see the checklist at the end.)

---

## Why the Bible app's hostname has to change too

This is the part that isn't a choice. Cloudflare stores **one** subdomain
value per account:

```
PUT /accounts/{account_id}/workers/subdomain
```

There is no per-worker variant. Their own documentation says it plainly:

> "Renaming the subdomain immediately changes the URL of **every** deployed
> Worker on the account that relies on `workers.dev`."

So on a `workers.dev` address, there is no way to give one worker a
different label from another. The label is a property of the *account*, not
of the *worker*.

The per-worker `workers_dev` toggle does exist, but all it does is turn a
worker's workers.dev route on or off. It cannot rename it.

---

## What actually breaks (and it is small)

Exactly **three** links reference the old hostname. All three are one-line
edits, and I have already written and tested scripts that do them for you.

### 1. `wordupbibleapp.pages.dev` — 2 links in one file

The "Read in the browser" button, and the "Web app" link in the footer.

Fix: `.\update-bible-app-link.ps1`

### 2. Your portfolio — 2 URLs in one file

`assets/js/projects.js` — the "Web app" secondary link and the demo URL.

Fix: `.\update-portfolio-links.ps1`

### 3. The sermon Worker — 1 line

`PUBLIC_BASE` in `wrangler.toml`.

Fix: change the value, then `npx wrangler deploy`.

### What does NOT break

**The Google Play Store listing.** I checked the live listing and it contains
**zero** references to a workers.dev address. Its developer website field
points at `wordupbibleapp.netlify.app`, and its privacy policy link points at
`bibleinafricanlanguages.netlify.app/privacy.html`. Neither is a Workers
address, so neither moves. **Your Play listing needs no edits at all** — the
app updates through the Play Store exactly as before.

---

## The one thing that is genuinely lost

> **Not applicable any more.** You are buying your own domain, so the
> account subdomain is not being changed and no worker loses its hostname.
> (For reference, in the subdomain path the old URLs stop working —
> Cloudflare does not create aliases or redirects for them.)

```
https://bible-app.leyesapps.workers.dev   →  will return an error
https://sermon-gate.leyesapps.workers.dev  →  will return an error
```

**Who is affected?** Anyone who saved those URLs. For the Bible app that
means anyone who bookmarked the web version but did not install it from the
Play Store. The Play Store itself is unaffected.

**Does this affect the podcast feed?** No — your members will have been
given the *new* shared link, and the feed URL is the one you hand out. But
if you have already shared `sermon-gate.leyesapps.workers.dev/feed.xml?k=...`
with anyone, you will need to re-share the new one. I have not seen evidence
that you have shared it yet, but it is worth checking.

---

## The alternative, if you would rather not move the Bible app at all

There is exactly one way to keep `bible-app.leyesapps.workers.dev` exactly
as it is: **give the podcast its own custom domain.**

```
https://sermons.winnersrva.org
```

That attaches a hostname to one Worker and leaves every other Worker
untouched. What it costs:

- Buy a domain. **Done — `winnersrva.org` (23 Nov 2026).**
- Point that domain's nameservers at Cloudflare and add it as a zone. The
  church website (`winnerschapelrichmondva.com`) is on A2 Hosting and is
  **not** affected — you would use a separate domain.
- Change `PUBLIC_BASE` to point at the new hostname.

Trade-off: a real domain that looks professional and is fully under your
control, at the cost of ~$10/year and about 20 minutes of DNS setup. Versus:
free, two minutes, and the Bible app's hostname changes.

**You do not have to decide this now.** The podcast works fine on
`workers.dev` either way, and you can add a custom domain later without
redeploying anything.

---

## The checklist

```
[ ] 1. Disable the R2 public development URL   ← DO THIS FIRST, one click
[ ] 2. Workers & Pages → Change → set your subdomain to "winnersrva"
[ ] 3. node setup.mjs                          (deploys the renamed worker)
[ ] 4. Set PUBLIC_BASE in wrangler.toml → npx wrangler deploy
[ ] 5. .\update-bible-app-link.ps1              (fixes 2 links, then publish)
[ ] 6. .\update-portfolio-links.ps1             (fixes 2 URLs, then git push)
[ ] 7. node members.mjs link                    (the one URL to share)
[ ] 8. Test in Pocket Casts
```

**Step 6 is the one people forget** — and right now the public R2 URL still
serves the whole feed with no key, so the gate is bypassable. See the warning
at the top of this document. It is one click:

```
R2 → my-church-sermons → Settings → Public Development URL → Disable
```

Then confirm it is closed:

```powershell
# On Windows PowerShell use curl.exe - plain `curl` is an alias for
# Invoke-WebRequest and does not understand -o / -w.
curl.exe -s -o NUL -w "%{http_code}`n" https://pub-e0671bc100674681b486cc94de5cf8bf.r2.dev/feed.xml
# must be 403 or 404, NOT 200
```

---

## Where you are right now

Verified live on 23 November 2026:

- `sermon-gate.leyesapps.workers.dev` is **already deployed and working** —
  shared mode, secrets set, feed correctly returns 403 without a key.
- `memberCount` is currently **0**, so no one has been added to the list yet.
- `PUBLIC_BASE` is still the placeholder `https://sermon-gate.YOUR-SUBDOMAIN.workers.dev`,
  which means **the feed's internal links are currently pointing nowhere** —
  they need the real value before members can actually play episodes. (This
  gets fixed automatically when you set the real hostname and redeploy.)
- The R2 public development URL is **still enabled**, which is why the gate is
  bypassable right now. See the warning at the top.
