# Site list (draft for your approval)

How each site is read:
- **api**: official JSON API or feed. Stable, no login, no AI cost.
- **board**: a company job board (Greenhouse, Lever, Ashby...). Public JSON, one board per company.
- **page**: a public search page read with AI or with CSS selectors (custom-site engine).
- **login**: needs your logged-in browser session. Their terms forbid automation; your account carries the risk.
- **key**: the API needs a free key from the site.

Every site ships **off**. You switch on the ones you want in Settings → Sites.
Built in = code written for it. Preset = a ready-made custom-site entry (search URL filled in);
presets may need selector fixes when a site changes its layout.

No single public source ranks 100 job sites, so this is not a "top 100" by traffic. Indeed leads
every traffic ranking and LinkedIn leads search traffic ([Semrush](https://www.semrush.com/website/top/global/jobs/),
[Ahrefs](https://ahrefs.com/websites/jobs-and-education)). The Morocco list comes from local rankings
([Dreamjob 2026](https://www.dreamjob.ma/emploi/classement-meilleurs-sites-emploi-recrutement-maroc/),
[Dreamjob guide](https://dreamjob.ma/guides/best-job-boards-morocco), [Betterteam](https://www.betterteam.com/job-posting-sites-morocco),
[Jobboardfinder](https://jobboardfinder.com/jobboard-rekrutecom-morocco)) and my own knowledge.
"check" means I could not confirm the site is still active.

## World

| # | Site | Type | Mode | Notes |
|---|------|------|------|-------|
| 1 | Indeed | login / page | preset | biggest by visits |
| 2 | LinkedIn Jobs | login | preset | Easy Apply possible in browser |
| 3 | Glassdoor | login | preset | |
| 4 | Remotive | api | built in | remote jobs |
| 5 | Arbeitnow | api | built in | Europe, many in Germany |
| 6 | Remote OK | api | built in | public JSON feed |
| 7 | Greenhouse boards | board | built in | you add company slugs |
| 8 | Lever boards | board | built in | you add company slugs |
| 9 | Ashby boards | board | built in | you add company slugs |
| 10 | Workable boards | board | preset | |
| 11 | SmartRecruiters | board | preset | public postings API |
| 12 | Recruitee | board | preset | |
| 13 | Adzuna | api + key | preset | many countries incl. FR, UK |
| 14 | Jooble | api + key | preset | aggregator, has Morocco |
| 15 | Careerjet / Optioncarrière | api + key | preset | aggregator, has Morocco |
| 16 | Himalayas | api | preset | remote jobs |
| 17 | Jobicy | api | preset | remote jobs |
| 18 | We Work Remotely | api (RSS) | preset | remote jobs |
| 19 | Working Nomads | page | preset | remote |
| 20 | Hacker News "Who is hiring" | api (Algolia) | preset | monthly thread |
| 21 | The Muse | api | preset | |
| 22 | USAJobs | api + key | preset | US government |
| 23 | Reed (UK) | api + key | preset | |
| 24 | France Travail | api + key | preset | France public service |
| 25 | APEC | page | preset | France, executives |
| 26 | Hellowork | page | preset | France |
| 27 | Welcome to the Jungle | page | preset | France/Europe, startups |
| 28 | Wellfound | login | preset | startups |
| 29 | ZipRecruiter | page | preset | US |
| 30 | Monster | page | preset | |
| 31 | SimplyHired | page | preset | |
| 32 | CareerBuilder | page | preset | |
| 33 | Dice | page | preset | tech, US |
| 34 | Built In | page | preset | tech, US |
| 35 | StepStone | page | preset | Germany/Europe |
| 36 | Totaljobs | page | preset | UK |
| 37 | InfoJobs | api + key | preset | Spain |
| 38 | Talent.com | page | preset | aggregator |
| 39 | Jobrapido | page | preset | aggregator |
| 40 | Bayt | page | preset | Middle East + North Africa |
| 41 | GulfTalent | page | preset | Gulf |
| 42 | Naukri | page | preset | India |
| 43 | Seek | page | preset | Australia |
| 44 | Computrabajo | page | preset | Latin America |
| 45 | Gupy | page | preset | Brazil |
| 46 | Upwork | login | preset | freelance |
| 47 | Internshala | page | preset | internships |
| 48 | Euraxess | page | preset | research jobs, EU |
| 49 | Idealist | page | preset | non-profit |
| 50 | Handshake | login | preset | students; school account needed |

## Morocco

| # | Site | Type | Mode | Notes |
|---|------|------|------|-------|
| 1 | Rekrute | page | preset | most cited Moroccan board |
| 2 | Emploi.ma | page | preset | one of the first Moroccan boards |
| 3 | MarocAnnonces (emploi) | page | preset | classifieds, many "send CV to" offers |
| 4 | Dreamjob.ma | page | preset | |
| 5 | Jobsquare.ma | page | preset | |
| 6 | Alwadifa Maroc | page | preset | public and private sector |
| 7 | ANAPEC | page | preset | national employment agency |
| 8 | Emploi-public.ma | page | preset | public sector competitions |
| 9 | Avito.ma (emploi) | page | preset | classifieds |
| 10 | Indeed Maroc (ma.indeed.com) | login / page | preset | |
| 11 | LinkedIn (Morocco filter) | login | preset | same adapter as World #2 |
| 12 | Optioncarrière Maroc | api + key | preset | Careerjet in Morocco |
| 13 | Jooble Maroc | api + key | preset | same adapter as World #14 |
| 14 | Bayt (Morocco) | page | preset | same engine as World #40 |
| 15 | iJob.ma | page | preset | |
| 16 | Wadifa-info | page | check | public jobs |
| 17 | Tanqeeb (Morocco) | page | check | aggregator |
| 18 | Novojob (Morocco) | page | check | |
| 19 | Stagiaires.ma | page | check | internships |
| 20 | Talent.com Maroc | page | check | |

I could confirm about 20 Moroccan job sites, not 50. Rather than pad the list with sites that may not
exist, the custom-site form (Settings → Sites → Add) lets you add any other site in a minute. Tell me
the names you know and I'll turn them into presets.

## What the first live test showed (from a cloud server, 20 Nov 2026)

- Work now: Remotive, Arbeitnow, Remote OK (APIs), Rekrute (public page, read by AI).
- Bot check (Cloudflare or "trafic inhabituel"): Emploi.ma, Dreamjob.ma, Optioncarrière, We Work Remotely.
  This server has a datacenter IP, which these sites challenge; from a home connection they may load. The
  app reports them as **blocked** and never tries to get past the check.
- Hellowork's robots.txt forbids its search page, so the app refuses it.
- Not tested yet: the login sites (LinkedIn, Indeed, Glassdoor, Wellfound) need your session first.

In the app today: 24 sites are seeded (all off): the 3 APIs, 3 company-board kinds, and 18 presets for the
pages marked above. The rest of the list can be added from Settings → Sites → Add site in a minute each.

## Your decision
1. Approve the list, or strike sites you don't want.
2. Name any Moroccan sites you use that are missing.
3. For the "key" sites, get the free keys when you turn them on (each preset links to where to get one).
