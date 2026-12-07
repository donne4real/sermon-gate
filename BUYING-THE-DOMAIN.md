# Buying `winnersrva.org` (or `.com`) — a complete guide

Prepared 23 November 2026. Everything below is verified, not assumed.

> **This is done.** `winnersrva.org` was bought on 23 November 2026, the zone
> was added to Cloudflare, and `sermons.winnersrva.org` is attached to the
> `sermons` Worker as a custom domain. It is live and working.
>
> The guide is kept for the record, and for the day somebody wants another
> domain. The steps still hold — but you do not need to run them again.

---

## 1. Is the domain available? Yes — all three

I checked the authoritative registries directly over RDAP (the official
registry protocol, not a reseller's search box):

| Domain | Registry | RDAP result | Available? |
|---|---|---|---|
| `winnersrva.com` | Verisign | HTTP 404 | ✅ **Yes** |
| `winnersrva.org` | PIR | HTTP 404 | ✅ **Yes** |
| `winnersrva.net` | Verisign | HTTP 404 | ✅ **Yes** |

A 404 from RDAP means the registry has no registration record — i.e. nobody
owns it. There are also **no DNS records** on any of the three (no nameservers
published), which confirms nothing is parked or held.

---

## 1b. `.org` vs `.com` — which should you pick?

**You can register `winnersrva.org`. There is no rule that says a church
needs a `.com`.** In fact, for a church, `.org` is arguably the better fit.

### Does `.org` require nonprofit status?

**No — and this is worth being precise about.** PIR's own FAQ says it
plainly:

> "**Yes, .ORG is an open and unrestricted domain. Anyone is allowed to
> register and use .ORG domain names.**"

There is no eligibility check, no 501(c)(3) requirement, no document to
upload, no local-presence rule, and no geographic restriction. You register
it like any other domain.

*(If you ever wanted the registry's own "we checked you are a real nonprofit"
signal, that is a different TLD — `.ngo` — which **does** run a validation
process with seven criteria and evidence of charity status. That is
unnecessary here and adds weeks of delay. Skip `.ngo`.)*

### The honest caveat

`.org` does not *certify* anything. The suffix itself carries no legal
meaning — any individual or company can hold one. What it communicates is a
*convention*: "this is a public-interest or community organisation rather
than a shop." For a church serving a congregation, that is exactly the right
signal, and it reads well next to `winnerschapelrichmondva.com`.

### Side by side

| | `winnersrva.com` | `winnersrva.org` |
|---|---|---|
| Reads as | A commercial site | A community / church / non-profit site |
| Restriction on who can buy it | Open | Open — **no nonprofit check** |
| Cloudflare Registrar, first year | ~$11.17 | **~$8.50** |
| Cloudflare Registrar, renewal | ~$11.17 | ~$11.20 |
| Registry | Verisign | PIR (Public Interest Registry) |
| Recognition | Highest — some people still type `.com` reflexively | Very well recognised for charities, communities, open source |
| Used by | 169.8M domains | 12M+ domains |

### My recommendation

**Take `winnersrva.org`.** For a church, the suffix is the single most
visible statement of what the site is, and it is the one choice members will
actually read. It is also cheaper in year one.

The one thing to know: **budget for the renewal price ($11.20), not the
purchase price ($8.50).** `.org` is one of the few TLDs where Cloudflare's
registration price is a promotion and the renewal is the true cost. Both
numbers are tiny, but the renewal is what recurs every year.

**If you would rather have the `.com`:** it is available too, at a flat
~$11.17 with no promo/renewal gap, and it is the more universally-typed
address. Either is a good choice — this is purely about the signal you want
the name to carry.

---

## 2. Where to buy it

### Option A — Cloudflare Registrar (best value for you)

**Price:** Cloudflare sells at wholesale with no markup.

| TLD | Year 1 | Renewal | Note |
|---|---|---|---|
| `.org` | **~$8.50** | ~$11.20 | First year is a promotion |
| `.com` | ~$11.17 | ~$11.17 | Flat — no gap |
| `.net` | ~$11.86 | ~$11.86 | Flat |

Competitors, for comparison (`.com`):

| | Year 1 | Year 2+ |
|---|---|---|
| **Cloudflare Registrar** | ~$11.17 | ~$11.17 |
| Porkbun | $11.81 | $11.81 |
| Namecheap | ~$10.98 | ~$14.78 ← renewal jump |
| GoDaddy | $0.01 (3-yr prepay) | $21.99 ← renewal jump |

**Why Cloudflare is the right choice for you specifically:**

- The domain must use Cloudflare DNS anyway — that's how you attach a custom
  domain to a Worker. So the "must use Cloudflare nameservers" condition that
  normally makes Cloudflare Registrar a drawback is **free for you**.
- No upsells, no hidden fees, no "buy email" prompts.
- WHOIS privacy and DNSSEC included.
- You already have a Cloudflare account with Workers, R2 and KV in it.

**One gotcha:** Cloudflare Registrar requires the domain to already be on
Cloudflare DNS with a **full setup** before you can enter an auth code for a
*transfer*. But for a **new purchase**, the domain automatically uses
Cloudflare nameservers — no nameserver dance needed. You just buy it and
it's ready.

### Option B — Porkbun (if you'd rather not tie it to Cloudflare)

$11.81 flat, same price forever, no nameserver condition, excellent UI and
API. Costs about $0.64/year more than Cloudflare. Only worth it if you
specifically want DNS independence.

### Option C — Namecheap / GoDaddy

**Not recommended.** Both use a cheap first year to win the signup, then
roughly double the price on renewal. GoDaddy's "$0.01 first year" actually
requires a 3-year prepay ($45.99 up front).

---

## 3. How to buy it (Cloudflare Registrar)

1. Log in to the Cloudflare dashboard
2. Go to **Domain Registration → Register Domains**
   (direct link: `https://dash.cloudflare.com/?to=/:account/domains/register`)
3. Type `winnersrva.org` (or `winnersrva.com`)
4. Choose **1 year** (you can add more later)
5. Enter your contact details. **Use a real, reachable email address** — ICANN
   requires you to verify it, and if you ever lose access to the domain,
   this email is how you get it back. Use the same email as your Cloudflare
   account if you can.
6. Payment: card, PayPal, or Google Pay
7. Cloudflare automatically assigns the domain to your account with
   **Cloudflare nameservers already set** — there's no DNS configuration step

**Total: about $8.50 for `.org` and 5 minutes.**

---

## 4. What to do after the purchase

### Step 1 — Add the domain as a zone

Even though Cloudflare Registrar already points the domain at Cloudflare DNS,
you still need the zone in your account:

> **Onboard a domain** → `winnersrva.org` → Free plan → Continue

You'll get two nameservers assigned. Because Cloudflare Registrar already set
them as the authoritative nameservers, the zone should go **Active within
minutes** (sometimes seconds).

### Step 2 — Attach the custom domain to the Worker

> **Workers & Pages → `sermons` → Settings → Domains & Routes → Add →
> Custom domain** → `sermons.winnersrva.org`

Cloudflare creates the DNS record and issues the certificate automatically.
You do not need to add any DNS records by hand.

### Step 3 — Deploy with the new base URL

In `wrangler.toml`:

```toml
[vars]
PUBLIC_BASE = "https://sermons.winnersrva.org"
```

Then:

```powershell
npx wrangler deploy
```

**Also disable the workers.dev route** so the raw hostname can't be used as
a second door into the feed:

```toml
workers_dev = false
```

### Step 4 — Point the feed and cover art at the right place

The feed template in R2 still has the old `r2.dev` URLs inside it, but the
Worker rewrites those to `PUBLIC_BASE` when it serves the feed — so this
step is only about the two files themselves:

```powershell
# Build the feed from the MP3s, then upload it and the cover art
cd C:\sermon-podcast
python scripts\build_feed.py --audio-dir .\audio --output-dir .\build ...
rclone copy .\build r2:my-church-sermons --metadata
```

> **Do not `curl` the feed from the bucket.** The public development URL is
> closed and answers `401`, so a download from it saves an error page rather
> than the feed.

### Step 5 — Close the public door (do this FIRST, before sharing anything)

> **R2 → `my-church-sermons` → Settings → Public Development URL → Disable**

Then verify:

```powershell
# On Windows PowerShell use curl.exe - plain `curl` is an alias for
# Invoke-WebRequest and does not understand -o / -w.
curl.exe -s -o NUL -w "%{http_code}`n" https://pub-e0671bc100674681b486cc94de5cf8bf.r2.dev/feed.xml
# must be 401, 403 or 404 - NOT 200
```

**Status: this is DONE.** The public URL now answers `401` and serves no feed
content, so the back door is shut. It was still open on 23 Nov 2026 — the
warning below is kept as history.

### Step 6 — Add members and get the one link

```powershell
node members.mjs add you@example.com "Your Name"
node members.mjs list
node members.mjs link
```

### Step 7 — Test

```powershell
curl.exe -s https://sermons.winnersrva.org/api/health
curl.exe -s -o NUL -w "%{http_code}`n" "https://sermons.winnersrva.org/feed.xml"
# must be 403 without the key
```

Then subscribe in Pocket Casts and confirm an episode plays.

---

## 5. What this does and does not change

### ✅ Untouched — nothing moves

| | Status |
|---|---|
| `bible-app.leyesapps.workers.dev` | **Unchanged.** Same hostname, same app, same Play listing. |
| `wordupbibleapp.pages.dev` | Unchanged |
| `portfolio.pages.dev` | Unchanged |
| `leye-ajibola.netlify.app` | Unchanged |
| `wordupbibleapp.netlify.app` | Unchanged |
| `bibleinafricanlanguages.netlify.app` | Unchanged |
| `winnerschapelrichmondva.com` (A2 Hosting) | Unchanged — different domain entirely |
| **The Cloudflare account subdomain** | **Unchanged** — stays `leyesapps` |
| Every other project you own | Unchanged |

### 🔄 Changes — the podcast only

| | Before | After |
|---|---|---|
| Worker name | `sermon-gate` | `sermons` |
| Feed URL | `sermon-gate.leyesapps.workers.dev/feed.xml?k=...` | `sermons.winnersrva.org/feed.xml?k=...` |
| Audio URLs | `...leyesapps.workers.dev/audio/...` | `sermons.winnersrva.org/audio/...` |
| The `winnersrva.org` domain itself | nothing | New: the root can host a landing page later |

### ⚠️ One consequence to plan for

The old `sermon-gate.leyesapps.workers.dev` URLs stop working once you deploy
with `workers_dev = false` and the new base URL.

**If you have already shared the old feed link with anyone, they need the new
one.** I have no evidence that you have shared it — `memberCount` is still 0
— but this is the one thing to check before you start sharing.

---

## 6. The naming you'd end up with

```
sermons.winnersrva.org          the feed + audio + portal
www.winnersrva.org              (nothing yet — you'd need to add it)
winnersrva.org                  (nothing yet — you can put a landing page here)
```

**A nice bonus you should know about:** with the domain on Cloudflare, you can
later point `winnersrva.org` at the church website, or put a simple
"Get the podcast" landing page on it. Right now it's just the podcast.

---

## 7. Cost summary

| Item | Cost |
|---|---|
| `winnersrva.org` | ~$8.50 first year, ~$11.20/year after |
| Cloudflare Workers Free | $0 |
| Cloudflare R2 | $0 (free tier covers ~10 GB; your ~3 GB of audio fits) |
| Cloudflare KV | $0 |
| **Total** | **~$11/year** |

Compare that to the workers.dev route: $0/year, but the hostname reads
`leyesapps`. For about $11/year you get a church-branded domain that the
church owns outright and nobody else can take.

---

## 8. Order of operations

**`winnersrva.org` was purchased on 23 Nov 2026** (registered via Cloudflare
Registrar, expires 2027-11-23, nameservers `keyla.ns.cloudflare.com` and
`koa.ns.cloudflare.com`).

Do these in this order:

```
[ ] 1. Buy winnersrva.org at Cloudflare Registrar      ✓ DONE
[ ] 2. Onboard the zone → Free plan → Active
[ ] 3. Disable the R2 Public Development URL            ← the real lock-down
[ ] 4. node setup-domain.mjs   (does steps 2's custom-domain attach,
[ ]                            the secrets, PUBLIC_BASE, workers_dev,
[ ]                            and the deploy — all in one)
[ ] 5. node members.mjs add / list / link
[ ] 6. Test in Pocket Casts
```

Step 3 before step 5, every time. A gate with the back door open is not a
gate.

**If `setup-domain.mjs` cannot attach the custom domain**, the zone has to
be active in your account first. Three scripts cover the cases:

```powershell
node check-domain.mjs    # is the zone in your account, and is it active?
node attach-domain.mjs   # attach it through the Cloudflare API (idempotent)
node get-kv-id.mjs       # find the KV namespace id if that is what failed
```

`attach-domain.mjs` talks to the Cloudflare API directly and prints the
exact error if the API refuses — which is more informative than the
wrangler flag. It changes nothing if the domain is already attached.

If you would rather do it by hand:

> Workers & Pages → `sermons` → Settings → Domains & Routes → Add →
> **Custom domain** → `sermons.winnersrva.org`

Then `npx wrangler deploy`. The scripts are safe to re-run.
