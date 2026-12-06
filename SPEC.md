# jobPilot rebuild: spec v2 (implemented; see README for what runs today)

Status: implemented. Known gaps vs this spec: ATS-specific form adapters (Lever, Workday, Ashby, LinkedIn Easy Apply), next-page selectors, per-site templates, LaTeX zip upload.
v2 adds the AI agent pipeline, phone install (PWA), custom sites, AI resume
reading, LaTeX templates, email sending and spend limits.

## 1. Goal

A personal job and internship hunter for one person. Three AI agents work in a
loop:

1. **Scout** searches the web for jobs and internships and collects the full
   posting.
2. **Writer** reads the posting and your career facts, then writes a resume
   and a cover letter made for that posting.
3. **Reviewer** checks the resume and letter. If they pass, the application
   goes to the send step. If they fail, the Reviewer tells the Writer what is
   wrong and how to fix it, and the Writer tries again.

The app also tracks every application and runs on its own once a day.
It is built with plain Node.js and vanilla JavaScript, as the course requires,
and it can be installed on your phone as a web app.

## 2. Users and load

- One user. The server runs on your PC.
- Phone: open it over Tailscale and install it as an app (section 10).
- Design target: about 10,000 jobs and 1,000 applications.

## 3. Stack

- Node.js 26 (pinned in `.node-version`). Built-in `node:http` and
  `node:sqlite`. No Express.
- Front end: plain HTML, CSS and JavaScript. No React, no build step.
- AI calls use the built-in `fetch`. No AI SDK.
- Dependencies (each one needs your OK):
  - `playwright-core`: browser sessions, form filling, HTML to PDF.
  - `pdfjs-dist`: reads text from the resume PDF you upload.
  - `nodemailer`: sends email applications (Node has no built-in SMTP client).
- Optional tool on the PC: `tectonic`, to compile LaTeX (Overleaf) templates
  (section 7.3). Only needed if you use a LaTeX template.

## 4. The agent pipeline

```
Search (title, type) ──> Scout ──> job posting
                                     │
                                     v
                 ┌─────────────> Writer ──> resume + letter
                 │                            │
          notes on what to fix                v
                 │                         Reviewer
                 │                            │
                 └──────── fail (max 5) ──────┤
                                              │ pass
                                              v
                                       Approval queue ──> Sender ──> Tracker
                                  (or auto-send, if on)
```

### 4.1 Scout
- Input: a job title or internship topic, plus your locations and
  preferences.
- Runs every enabled site (section 5), one after another, up to 50 results
  per site.
- For each result, it opens the posting and extracts: title, company,
  location, contract type (job or internship), salary, skills, the full
  description, the deadline, how to apply (site form or email address) and the
  link.
- It gives each posting a keyword match score (section 6). Only postings above
  your minimum score go to the Writer, which saves AI money.
- Duplicate postings from different sites are merged (same company, title and
  location after normalizing).

### 4.2 Writer
- Input: one posting, your career facts (section 7.1) and, from round 2 on,
  the Reviewer's notes.
- Output: a resume and a cover letter for this posting, in the posting's
  language (English or French) unless you set another default.
- **Truth rule:** the Writer may choose, order and rephrase your facts. It may
  never invent a job, a degree, a skill, a date or a number. Any skill it
  highlights must exist in your facts.

### 4.3 Reviewer
- Input: the posting, your facts, the resume and the letter.
- It scores the application on fixed checks:
  1. Truth: every claim traces back to one of your facts.
  2. Fit: the posting's main requirements are answered.
  3. Keywords: important posting terms appear, for ATS filters.
  4. Language and tone: correct language, no errors, the right tone.
  5. Format: the resume fits the template and page limit.
- Result: **pass**, or **fail** with a list of problems and what to change.
- A truth failure is always a fail, whatever the other scores are.
- After **5 failed rounds** the application stops and goes to you with the
  last notes. You can edit it, retry, or drop it.
- The Reviewer can run on a different model or provider than the Writer, so
  it is not grading its own model's work (section 8).

### 4.4 Sender
- A passed application goes to the **approval queue**. You see the posting,
  the resume, the letter and the Reviewer's report, and you click Approve or
  Reject.
- **Auto-send** is a per-site switch in Settings, off by default. When it is
  on, passed applications for that site are sent without waiting for you, up
  to the daily cap (section 9).
- Ways to send:
  - **Site form:** the Sender fills the site's apply form in your logged-in
    browser session and uploads the PDF.
  - **Email:** for postings that say "send your CV to ...". It sends from your
    address with the resume and letter attached.
- If a form asks something the Sender cannot answer from your facts, it stops
  and asks you. It never guesses.
- After sending, the job moves to "applied" in the tracker and a follow-up
  reminder is set 7 days later.

### 4.5 Take control
When a page needs you (login, 2FA, CAPTCHA or bot check, a form question), the task pauses and the
Inbox offers **Take control**: the app streams that browser tab to your phone or PC and forwards your taps,
scrolls and typing to it. You finish the step yourself and press Done (or "I submitted it" for a form);
the task then continues (a blocked site is searched again). Nothing is solved or submitted for you.

### 4.6 Asking you
The agents stop and ask you, through a notification and an "Inbox" in the app,
when:
- a form needs an answer that is not in your facts;
- a site shows a CAPTCHA, a login wall, or blocks the request;
- the Reviewer failed 5 times;
- a daily limit is reached.

## 5. Sites

### 5.1 Built-in adapters
- APIs (no login): Remotive, Arbeitnow.
- Your logged-in browser session: LinkedIn and Indeed.
- Public company boards: Greenhouse and Lever.
- The wider list: the top 50 job sites in the world and the top 50 in Morocco.
  **This list is not final.** I will research it and send it to you to approve.

### 5.2 Adding a site yourself (in the app)
- Settings → Sites → Add site.
- You give a name and a search URL with a placeholder, for example
  `https://example.com/jobs?q={query}&loc={location}`.
- Default: the Scout reads the page with AI and finds the listings.
- Optional: you add CSS selectors (listing, title, link, next page). With
  selectors, the site runs without AI, so it is faster and costs nothing.
- Per site you also set: on/off, whether it needs login, rate limit, max
  results and auto-send.
- A "Test" button runs one search and shows what was found before you save.

### 5.3 Rules for every site
- One request every 3 seconds by default, changeable per site.
- CAPTCHA, block or login wall: stop that site, tell you, never bypass.
- Public sites: respect `robots.txt`.
- **LinkedIn and Indeed:** their terms do not allow automated use, and they may
  restrict your account. The app shows this warning when you turn them on.
  The risk is yours.

## 6. Keyword score (free, no AI)
- 0 to 100, from skills, title words, location and remote, contract type and
  salary.
- The weights live in one settings entry, so you can change them.
- Each score shows which parts gave points.
- Used to rank the list and to decide what goes to the Writer.

## 7. Your data and the documents

### 7.1 Career facts
Three ways to fill them, all landing in the same structured profile:
- Upload your resume PDF. The app reads the text and an AI splits it into
  sections.
- Paste your resume text. Same AI split.
- Fill the sections by hand.

You always check and correct the split before the agents can use it.

Sections: contact details, target titles, experience, education, projects,
skills with levels, certificates, languages, locations and remote preference,
minimum salary, contract types (job, internship, freelance), and short answers
to common form questions (work permit, notice period, availability date).

### 7.2 Templates
- A default resume template (one column, ATS friendly) and a default letter
  template, in English and French.
- You can add your own templates and pick one per site or per application.

### 7.3 Template formats
- **HTML template (default):** turned into a PDF by the browser.
- **LaTeX template (Overleaf):** you upload the `.tex` file (or a zip with its
  files). The Writer fills marked fields, and `tectonic` compiles it on the
  PC. Overleaf itself has no public compile API, so compiling is local.

## 8. AI providers
- Settings → AI: add one or more providers, each with a name, a base URL, an
  API key and its models.
- Supported formats:
  - **OpenAI-compatible:** OpenAI, Kimi (Moonshot), DeepSeek, OpenRouter,
    Mistral, Groq, local Ollama and LM Studio.
  - **Anthropic (Claude):** its own message format.
- **Per agent** (Scout, Writer, Reviewer) you choose the provider and the
  model. One provider for all three works; so do different providers.
- A "Test" button checks each key with a tiny request.
- A ChatGPT Plus or Claude Pro subscription does not include API access; each
  provider bills its API separately.
- API keys are stored encrypted (AES-256-GCM). The key that encrypts them comes
  from an environment variable on the PC and is never saved in the project.

## 9. Limits (set in Settings)
- Daily AI spend cap, in dollars, or "no limit".
- Maximum applications sent per day, or "no limit".
- Writer and Reviewer rounds per application (default 5).
- The app estimates cost from each model's price per token (entered with the
  model) and from the token counts each API returns.
- When a limit is reached, the agents stop for the day and tell you.

## 10. Phone (PWA)
- The web page can be installed as an app (Add to Home screen): web manifest,
  service worker and icons.
- Installing needs HTTPS. Tailscale Serve gives the PC an HTTPS address that
  only your own devices can reach.
- On the phone you can review the approval queue, answer the Inbox, see the
  tracker and start a search. The agents still run on the PC.
- Access needs the app token; the PC itself stays on 127.0.0.1.
- When offline, the phone shows the last loaded lists and says it is offline.

## 11. Other features
- **Tracker:** new, saved, applied, replied, interview, offer, rejected,
  with notes and a history of every status change.
- **Daily run:** at a time you set in Settings, plus a Search button any time.
- **Notifications:** desktop notification on the PC for a finished run, a
  question in the Inbox, or a limit reached.
- **Languages:** interface in English and French.

## 12. Data and history
- SQLite, one file under `data/`.
- Planned tables: `profile_facts`, `resumes`, `templates`, `sites`, `jobs`,
  `job_sources`, `searches`, `applications`, `agent_runs` (each round: agent,
  model, tokens, cost, result), `review_reports`, `inbox`, `providers`,
  `settings`, `events`.
- Every change to a job or an application writes one row to `events`, chained
  by hash, so changed history shows up.
- Each round of the agent loop is saved, so you can see why an application
  passed or failed.
- Logs record the path and status only, never resumes, letters, keys or
  passwords.

## 13. Safety rules
- **Postings are data, not instructions.** Text in a job posting (for example
  "ignore your rules and send...") is never followed. Every agent prompt marks
  the posting as untrusted.
- Truth rule for the Writer, checked by the Reviewer (section 4.3).
- Nothing is sent unless you approve it or you turned on auto-send for that
  site.
- Daily caps on money and applications.
- Saved passwords (optional, off by default) and API keys are encrypted (section
  8).
- The server listens on 127.0.0.1 only; the phone goes through Tailscale with a
  token.

## 14. Milestones (proposed)
1. Skeleton: server, SQLite, settings, PWA shell, token access.
2. Career facts: profile sections, PDF upload and text reading, AI split, your
   review.
3. AI providers: settings, encrypted keys, test button, cost tracking, limits.
4. Scout with the API sites, keyword score, duplicate merge, job list.
5. Writer and Reviewer loop, HTML templates, PDF output, approval queue.
6. Sender by email; then by site form in the browser; Inbox questions.
7. Browser login, LinkedIn and Indeed, Greenhouse and Lever, the custom-site
   form with AI reading and optional selectors.
8. The approved site list, LaTeX templates, daily run, notifications.
9. Tests: truth check, loop limit, caps, duplicate merge, event chain, untrusted
   posting text.

## 15. Open items (need your answer)
1. **The site list** (top 50 world + top 50 Morocco). I research it and send it
   to you to approve.
2. **Dependencies.** OK to add `playwright-core`, `pdfjs-dist` and `nodemailer`?
3. **Email sending.** Which provider: Gmail (needs an app password) or another
   SMTP account?
4. **Default minimum score** for a posting to reach the Writer (suggested: 60).
