# Restricting the Winners Richmond Sermon Feed

Turns the currently-public podcast into a **members-only** archive.

**The short version:** there is one feed link. Everyone who is registered gets
that same link. Anyone who is not registered cannot get it, and even if they
find it by accident, the podcast directory will not list it.

The sermon audio never moves. It stays in the same R2 bucket. What changes is
that nothing is reachable without the secret key.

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
   │  https://sermon-gate.xxx.workers.dev/         │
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

## Step 2 — Run setup

```bash
node setup.mjs
```

It will:

1. Open a browser so you can log in to Cloudflare.
2. Create a KV namespace (`sermon-gate-members`) to hold the member list.
3. Create three secrets — `FEED_SECRET`, `ADMIN_SECRET` and `SHARED_KEY` —
   and write the namespace id into `wrangler.toml`.
4. Deploy the Worker and print its URL.
5. Print **the one link your members will use**.

**Copy the Worker URL.** It looks like:

```
https://sermon-gate.abc123xyz.workers.dev
```

---

## Step 3 — Point the Worker at itself

Open `wrangler.toml` and replace the placeholder:

```toml
[vars]
PUBLIC_BASE = "https://sermon-gate.abc123xyz.workers.dev"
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

```bash
curl -o /dev/null -w "%{http_code}\n" https://pub-e0671bc100674681b486cc94de5cf8bf.r2.dev/feed.xml
```

It must print `403` or `404` — **not** `200`.

---

## Step 6 — Register your members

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

---

## Step 7 — Share the link

```bash
node members.mjs link
```

It prints the one URL. It reads `PUBLIC_BASE` from `wrangler.toml` and asks
Cloudflare for `SHARED_KEY` on its own, so normally it just works.

If it cannot reach Cloudflare, set them by hand:

```powershell
# PowerShell
$env:PUBLIC_BASE = "https://sermon-gate.abc123xyz.workers.dev"
$env:SHARED_KEY = "<the value from: npx wrangler secret list>"
node members.mjs link
```

### How a member adds it to Pocket Casts

1. Open the portal (`https://sermon-gate.abc123xyz.workers.dev/`) and type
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
https://sermon-gate.<your-account>.workers.dev
```

That is a real, public HTTPS address that works in any podcast app. You do
not need a domain, and you do not need to change any DNS.

A custom domain (`sermons.yourchurch.org`) would only be cosmetic — a
prettier link for members to see. It also costs you real work: the domain
has to be on Cloudflare DNS in the same account as the R2 bucket, and
`winnerschapelrichmondva.com` is currently on A2 Hosting. That would mean
moving the whole church website's DNS. **Not worth it for this.**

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

> **Important — read this once.** In this simple setup, removing someone
> stops them getting the link *from the portal*. It does **not** kill a link
> they already saved, because everyone shares the same one. If that matters
> to you, rotate the key (see below) — or switch to per-member links (see
> "Going further" at the end).

### Rotating the key

If the link leaks, change it for everyone at once:

```bash
npx wrangler secret put SHARED_KEY
```

Paste in a new long random string. Everyone's old link stops working and you
hand out the new one. Your existing members will need the new link.

### Checking the feed is healthy

```bash
curl https://sermon-gate.abc123xyz.workers.dev/api/health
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
node test/run.mjs             # 48 checks - both modes, auth, tampering, revocation
python3 test/browser.py       # 16 checks - the portal in a real browser
python3 test/browser_shared.py # 15 checks - the simple one-link flow
```

All three must pass. They caught four real bugs during development,
including a signing mismatch that would have locked every member out.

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
| `test/run.mjs` | Logic tests, both modes (48 checks). |
| `test/browser.py` | Browser tests, per-member mode (16 checks). |
| `test/browser_shared.py` | Browser tests, simple mode (15 checks). |
| `test/serve.mjs` | Local server used by the browser tests. |
| `test/feed.xml` | A copy of the live feed, used by the tests. |
