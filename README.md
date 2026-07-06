# naukri-automate

Playwright + TypeScript framework that logs into **naukri.com** once, reuses the
authenticated session, and applies to jobs that match your **skills** and **years of
experience** (read from your CV + `data/job-preferences.json`).

Built to the same standard as the team-hub-e2e suite: an auth **fixture**, a **reusable
& self-healing storage state**, page objects, and `globalSetup` login.

## Folder structure

```
naukri-automate/
├── playwright.config.ts          # single chromium project + globalSetup login
├── package.json / tsconfig.json
├── .env.local.example            # copy to .env.local, add NAUKRI_USERNAME/PASSWORD
├── .mcp.json                     # Playwright MCP server (for live DOM exploration)
├── data/
│   └── job-preferences.json      # keywords, locations, skills, experience, match rules, limits
├── cv/                           # drop your CV here (PDF/TXT/MD) — git-ignored
├── test-auth-states/             # reusable storage state per account — git-ignored
└── src/
    ├── fixtures/authFixtures.ts  # authenticatedPage/Context fixture (reusable + self-healing)
    ├── setup/globalAuth.setup.ts # one-time login -> saves storage state
    ├── pom/
    │   ├── base/                 # BasePage / BaseComponent (with selector fallbacks)
    │   ├── NaukriLogin.ts        # login flow + isLoggedIn check
    │   └── pages/
    │       ├── JobSearchPage.ts  # build search URLs, scrape result tiles
    │       └── JobApplyPage.ts   # apply + post-apply chatbot questionnaire
    ├── support/
    │   ├── env.ts                # loads .env / .env.local
    │   ├── credentials.ts        # env-driven account + auth-state path resolution
    │   ├── jobPreferences.ts     # typed loader for data/job-preferences.json
    │   ├── cvParser.ts           # extracts skills + years from your CV
    │   ├── jobMatcher.ts         # pure scoring: skills overlap + experience fit
    │   ├── logger.ts
    │   └── browserViewport.ts
    └── specs/apply-jobs.spec.ts  # search -> match -> apply, capped per run
```

## Setup

```bash
npm install                       # install deps
npx playwright install chromium   # download the browser
cp .env.local.example .env.local  # then add your Naukri credentials
```

> **CV format:** `.txt` / `.md` are parsed out of the box. For PDF CVs, also run
> `npm i -D pdf-parse` (kept optional because some npm registries don't serve it) — the
> parser then reads PDFs automatically; otherwise export your CV as TXT/PDF→TXT.

1. Put your credentials in `.env.local` (`NAUKRI_USERNAME`, `NAUKRI_PASSWORD`).
2. Drop your CV into `./cv` (PDF, TXT, or MD).
3. Edit `data/job-preferences.json` — keywords, locations, skills, experience band, limits.

## Run

```bash
npm run apply           # headless
npm run apply:headed    # watch the browser
npm run apply:debug     # Playwright inspector
```

`globalSetup` logs in once and writes `test-auth-states/<key>.json`. Every later run
reuses it (no repeat login). Force a fresh login with `AUTH_REFRESH=true`.

## How matching works

- **CV** (`src/support/cvParser.ts`) → detected skills + best-effort total years.
- **Preferences** (`data/job-preferences.json`) → search terms + match thresholds.
- **Matcher** (`src/support/jobMatcher.ts`, pure/testable) applies a job only when:
  the title contains an allowed keyword, no excluded keyword is present, skill overlap
  ≥ `minSkillOverlap`, and the candidate's years fall inside the job's stated band.

## Selectors (verified live)

The POM selectors were confirmed against naukri.com via the Playwright MCP and an
end-to-end real application:

| Area        | Selector                                                            |
| ----------- | ------------------------------------------------------------------- |
| Login email | `#usernameField` (placeholder "Enter Email ID / Username")          |
| Login pass  | `#passwordField`                                                    |
| Login submit| `button.blue-btn[type="submit"]` (not the `button.otpButton`)       |
| Logged in   | URL `naukri.com/mnjuser/...`                                        |
| Result tile | `.srp-jobtuple-wrapper` (`data-job-id`)                             |
| Tile fields | `a.title` (href), `.comp-name`, `.loc`, `.exp`, `.tags-gt li`, `.job-desc` |
| Apply       | `#apply-button` (renders twice — use `.first()`)                    |
| External    | `#company-site-button` ("Apply on company site")                   |
| Chatbot     | drawer `.chatbot_DrawerContentWrapper`; answer `div.textArea[contenteditable="true"]`; Save `div.sendMsg`; success → `/myapply/saveApply` |

**Chatbot questionnaire:** Naukri asks recurring *"How many years of experience do you
have in &lt;skill&gt;?"* questions. `JobApplyPage.answerFor()` answers with your total
years when the skill is in your profile, otherwise `0` (honest), and handles
notice-period / CTC questions from the `CANDIDATE_*` env vars.

To re-verify after a Naukri redesign, use the configured `playwright` MCP server
(`.mcp.json`): navigate, `browser_snapshot`, confirm selectors, then tighten the POMs.

> ⚠️ Automating job applications interacts with a real account. Keep
> `limits.maxApplicationsPerRun` conservative and review `excludeKeywords`.