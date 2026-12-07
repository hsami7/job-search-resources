# jobPilot 2

A personal job and internship hunter. Three AI agents work in a loop:

1. **Scout** searches the sites you turned on and reads each posting.
2. **Writer** writes a resume and a cover letter for that posting, using only your career facts.
3. **Reviewer** grades them (truth, fit, keywords, language, format). A fail goes back to the Writer with
   notes; after 5 failed rounds (configurable) the application comes to you.

A passed application waits in **Applications** for your approval, unless you switched on auto-send for that
site. Plain Node.js and vanilla JavaScript; installable on a phone as a web app (PWA).

The full spec is in [SPEC.md](SPEC.md); the site list and how each one is read is in [SITES.md](SITES.md).

## Run

```bash
npm install
npm start            # http://127.0.0.1:4320
npm test             # 103 tests, offline (fake AI vendor, fake mail, fake PDF, fake browser tab, RFC push vectors)
```

Needs Node 24+ (built-in `node:sqlite`; `.node-version` pins 26.12.0) and Chrome, Chromium or Brave
(`JOBPILOT_BROWSER=/path/to/browser` if it is not found). Data lives in `./data` (git-ignored).

| Variable | Purpose |
|---|---|
| `PORT`, `HOST` | listen address (default `127.0.0.1:4320`) |
| `JOBPILOT_DATA` | data folder (default `./data`) |
| `JOBPILOT_SECRET_KEY` | key that encrypts API keys and passwords; without it a key file is made at `~/.config/jobpilot/secret.key` |
| `JOBPILOT_ALLOWED_HOSTS` | extra host names allowed in, e.g. your Tailscale name; they need the access token |
| `JOBPILOT_PUBLIC_URL` | the address your phone uses (e.g. `https://pc.tailnet.ts.net:10446`); Settings → Phone shows the sign-in link on the PC |
| `JOBPILOT_BROWSER` | browser executable |
| `DISPLAY` | needed for the visible login and form windows (e.g. `:1` on a VNC desktop) |

## First steps in the app

1. **Profile**: upload your resume (PDF or DOCX) and press *Fill from resume with AI*, or fill the
   sections by hand. Check everything, tick *reviewed*, save. The agents refuse to run before that.
2. **AI**: add a provider (OpenAI, Claude, Kimi, DeepSeek, OpenRouter, Mistral, Groq, Ollama...), its API key
   and its models with prices, press *Test*, then pick a model for each agent. A ChatGPT Plus or Claude Pro
   subscription does not include API access.
3. **Sites**: turn on the sites you want. Press *Edit → Test* on a preset before relying on it. For LinkedIn
   and Indeed press *Log in* and sign in in the window that opens.
4. **Settings**: daily run time and searches, limits (daily AI spend, applications per day, rounds,
   minimum score), letter language and tone, templates, email (SMTP) for "send your CV to" offers.
5. **Search**, or wait for the daily run. Good matches go to the Writer on their own.

## Phone

Over Tailscale: start with `JOBPILOT_ALLOWED_HOSTS=<pc>.<tailnet>.ts.net`, expose it with
`tailscale serve --bg --https=<port> 4320`, and open `https://<pc>.<tailnet>.ts.net:<port>/?token=<data/access-token>`
once. That sets a 30-day session cookie (a random id, not the token). Then use *Add to Home screen*.

## Take control (login, CAPTCHA, form questions)

When a page needs a human, the task pauses and the Inbox shows **Take control**. Pressing it streams that
one browser tab into the app, on your phone or PC: tap and scroll on the picture, type in the box under
it. The page is the real tab in jobPilot's own browser (profile in `data/browser-profile`, not your
personal browser), so what you do there is kept.

- **Blocked site** (Cloudflare, CAPTCHA, "verify you are human", 403/429, a login wall): pass the check or
  sign in yourself, press **Done, continue**, and that site is searched again.
- **Log in / Open in browser** (Sites screen): sign in once, press Done; later searches reuse the session.
- **Apply by link**: the form is filled from your facts and handed to you with a list of what it could not
  answer. You submit it on the site, then press **I submitted it** (only that marks it sent). Cancel puts it
  back in the queue.
- Nothing is clicked or solved for you. Idle sessions close after 30 minutes; a restart ends them.
- With a display (`DISPLAY` set, or macOS/Windows) the browser is also a visible window on that screen;
  without one it runs headless and take-control still works. Optional: Settings → Full desktop link (for
  example your noVNC page) adds a link on the take-control screen; keep that link private.

## What it will and will not do

- The Writer may only use your facts. A code check (not just the AI) rejects any employer, title, date,
  school, skill, certificate or number that is not in your facts.
- Text from job sites is passed to the AI as untrusted data; instructions inside a posting are ignored.
- Email applications are sent for you (after approval, or with auto-send on). Site forms are filled and
  handed to you through Take control: the app never clicks a site's final submit button.
- CAPTCHAs and bot checks are never bypassed: the page is handed to you. Public pages respect `robots.txt`.
- LinkedIn, Indeed and Glassdoor forbid automated use in their terms; turning them on may get your account
  restricted. The app warns you and rate-limits them, but the risk is yours.
- API keys, the SMTP password and saved site passwords are encrypted (AES-256-GCM) and never sent back to
  the browser.

## Layout

```
server/
  main.js            boot, daily scheduler
  app.js             HTTP routes
  db.js events.js    SQLite + hash-chained history
  facts.js resume.js career facts, resume upload and text extraction
  jobs.js scoring.js job store, duplicate merge, keyword score
  ai.js              providers, per-agent models, cost and spend cap
  agents/            scout, writer, reviewer, truth check, sender, pipeline, resume parser
  sites/             adapters (APIs, company boards, custom AI/selector reader), presets, polite fetching
  templates.js       HTML/LaTeX templates -> PDF
  browser.js         shared browser profile, login page, PDF rendering
  takeover.js        Take control: stream one tab (screencast over SSE), forward your input
  auth.js            loopback / tailnet token sessions
web/                 PWA: index.html, app.js, i18n.js (English, French), sw.js, manifest
test/                node:test suites
```

## Docker

One container with the app, Chromium and OCR (French, English, Arabic). Data and the encryption key live in a named volume.

```
docker compose up -d --build
docker compose logs jobpilot | grep "sign in"     # open that link once; the browser keeps the session
```

The port is published on `127.0.0.1` only. For a phone, use Tailscale: add your tailnet name to `JOBPILOT_ALLOWED_HOSTS` and set `JOBPILOT_PUBLIC_URL` in `docker-compose.yml`. Chromium runs headless without its sandbox inside the container (`JOBPILOT_NO_SANDBOX=1`), so "Take control" is the way to see and drive any page. A fake or local AI vendor on your host needs `JOBPILOT_ALLOW_PRIVATE=1` and `host.docker.internal` in the provider URL. Times follow `TZ` (default `Africa/Casablanca`).

Backup: `scripts/backup.sh` writes `backups/jobpilot-<date>.tar.gz` and keeps 14. Restore: `docker compose stop jobpilot`, then `docker compose run --rm -T --no-deps --entrypoint sh jobpilot -c 'rm -f /data/jobpilot.db-wal /data/jobpilot.db-shm; tar -xzf - -C /data' < backups/<file>`, then `docker compose up -d`. The sign-in link is printed only on the first start; later: `docker compose exec jobpilot cat /data/access-token`.

## Also in this version

- **Verification walls:** a captcha, Cloudflare check, OTP or account-lock page is detected on searches (handed to Take control) and on application forms (listed as "you solve it"). Patterns are deliberately broad: a false alarm costs one click.
- **Matching:** seniority scoring, a blacklist of companies and keywords (score 0, never auto-written), a per-posting skill gap, an on-demand AI fit check, and match alerts above a score you choose.
- **Tracking:** Kanban board with drag and drop, funnel stats by site and by CV template, a calendar (.ics) of follow-ups and deadlines, and a one-line daily summary that says what waits for your approval.
- **Reach:** a "Send to jobPilot" bookmarklet, ReKrute and MarocAnnonces selectors, Greenhouse company pages that embed the form, and an Arabic right-to-left interface (core screens; the rest falls back to English).
- **Resume reading:** PDF (two columns, accents, Arabic names in reading order) and DOCX. A scanned PDF is read with OCR when `tesseract` + `pdftoppm` are installed, or when `JOBPILOT_OCR` names a program that prints a PDF's text.
- **Forms:** follows a posting's Apply link, opens Lever/Ashby form pages directly, fills text fields, drop-downs and yes/no radio groups from your facts. It never ticks consent boxes. What you type into the fields it left to you is saved under Profile → Saved answers when you press "I submitted it", and filled next time.
- **By design not automated:** Workday (needs your account), LinkedIn and Indeed (their terms forbid automation). Those pages are opened for you.
- **Closed postings** are flagged before any AI money is spent and again before sending.
- **After applying:** follow-up and thank-you drafts and an interview prep sheet (job page), both checked against your facts.
