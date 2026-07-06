// End-to-end flow: search Naukri for the configured keywords/locations, score each result
// against the candidate profile (CV-derived skills + years merged with job-preferences.json),
// and apply to the matches up to the per-run cap. Uses the reusable authenticated session.
import { authTest as test } from "../fixtures/authFixtures"
import { expect } from "@playwright/test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { loadJobPreferences } from "../support/jobPreferences"
import { parseCv } from "../support/cvParser"
import { evaluateJob, type CandidateProfile, type ScrapedJob } from "../support/jobMatcher"
import { JobSearchPage } from "../pom/pages/JobSearchPage"
import { JobApplyPage, type ChatbotProfile } from "../pom/pages/JobApplyPage"
import { logger } from "../support/logger"

test.describe("Naukri auto-apply", () => {
  test("applies to jobs matching skills and experience", async ({ authenticatedPage, authenticatedContext }) => {
    const prefs = loadJobPreferences()

    // Env overrides for safe, incremental runs (e.g. MAX_APPLICATIONS=1 to validate).
    if (process.env.MAX_APPLICATIONS) prefs.limits.maxApplicationsPerRun = Number(process.env.MAX_APPLICATIONS)
    if (process.env.MAX_PAGES) prefs.limits.maxPagesToScan = Number(process.env.MAX_PAGES)

    // Applying over a slow site needs minutes. A targeted job's confirm step now stays on the
    // chatbot for a manual-answer window (>=120s, CHATBOT_CONFIRM_TIMEOUT_MS) so a person can
    // finish a screening question the automation couldn't. Budget that window plus ~60s of
    // open/apply/scan headroom per targeted job, with a floor so small caps still get runway.
    // The run stops at runDeadline — far enough before the hard test timeout that an in-flight
    // job (including the full manual window) can finish and the summary still prints instead of
    // the worker being killed mid-flight.
    const manualConfirmMs = Math.max(Number(process.env.CHATBOT_CONFIRM_TIMEOUT_MS || 120_000), 120_000)
    const perJobMs = Number(process.env.PER_JOB_BUDGET_MS || manualConfirmMs + 60_000)
    const testTimeoutMs = Math.max(prefs.limits.maxApplicationsPerRun, 4) * perJobMs + 180_000
    test.setTimeout(testTimeoutMs)
    const runBudgetMs = Number(process.env.RUN_BUDGET_MS || testTimeoutMs - (manualConfirmMs + 60_000))
    const runDeadline = Date.now() + runBudgetMs

    const cv = await parseCv(prefs)

    // Resolve the candidate profile: union of preference skills + CV-detected skills,
    // and years from the CV when cvOverridesExperience is set (else the preference value).
    const skills = Array.from(new Set([...prefs.skills, ...cv.skills]))
    const totalYears =
      prefs.experience.cvOverridesExperience && cv.totalYears !== undefined
        ? cv.totalYears
        : prefs.experience.totalYears
    const candidate: CandidateProfile = { skills, totalYears }
    logger.info(`[RUN] Candidate: ${totalYears ?? "?"} yrs, ${skills.length} skills.`)

    // Answers for Naukri's post-apply chatbot questionnaire (verified live: recurring
    // "how many years of experience in <skill>?" questions + notice/CTC).
    const chatbot: ChatbotProfile = {
      totalYears: totalYears ?? Number(process.env.CANDIDATE_TOTAL_YEARS || 5),
      skills,
      locations: prefs.locations,
      currentLocation: process.env.CANDIDATE_CURRENT_LOCATION || "Vadodara",
      preferredLocationAnswer: process.env.CANDIDATE_PREFERRED_LOCATION || "Anywhere in India",
      noticeDays: process.env.CANDIDATE_NOTICE_DAYS,
      currentCtc: process.env.CANDIDATE_CURRENT_CTC,
      expectedCtc: process.env.CANDIDATE_EXPECTED_CTC,
      dateOfBirth: process.env.CANDIDATE_DOB || "05/04/1994",
      middleName: process.env.CANDIDATE_MIDDLE_NAME || "Anil",
      defaultAnswer: process.env.CANDIDATE_DEFAULT_ANSWER,
    }

    const search = new JobSearchPage(authenticatedPage)

    // Confirm the reusable session is actually authenticated before doing anything mutating.
    await search.goto("https://www.naukri.com/mnjuser/homepage")
    expect(authenticatedPage.url(), "Session not authenticated — re-run with AUTH_REFRESH=true").not.toContain(
      "/nlogin/",
    )

    const seen = new Set<string>()
    const considered: ScrapedJob[] = []
    let applied = 0
    const summary: { title: string; company?: string; outcome: string; url?: string }[] = []

    outer: for (const keyword of prefs.searchKeywords) {
      for (const location of prefs.locations.length ? prefs.locations : [undefined]) {
        for (let pageNo = 1; pageNo <= prefs.limits.maxPagesToScan; pageNo++) {
          if (applied >= prefs.limits.maxApplicationsPerRun) break outer
          if (Date.now() > runDeadline) {
            logger.warn("[RUN] Time budget reached — stopping scan and reporting.")
            break outer
          }

          await search.open(keyword, location, pageNo)
          const jobs = await search.scrapeJobs()
          if (jobs.length === 0) break // no more results for this keyword/location

          for (const job of jobs) {
            if (applied >= prefs.limits.maxApplicationsPerRun) break outer
            if (Date.now() > runDeadline) break outer

            const dedupeKey = job.id ?? `${job.title}@${job.company ?? ""}`
            if (seen.has(dedupeKey)) continue
            seen.add(dedupeKey)
            considered.push(job)

            const verdict = evaluateJob(job, candidate, prefs)
            if (!verdict.apply) {
              logger.debug(`[SKIP] ${job.title} — ${verdict.reasons.join("; ")}`)
              continue
            }
            logger.info(`[MATCH] ${job.title} @ ${job.company ?? "?"} (score ${verdict.score})`)

            // A single job failing must not abort the whole run — record it and move on.
            let outcome: string
            try {
              outcome = await applyToJob(authenticatedContext, job, prefs.limits.skipExternalApply, chatbot)
            } catch (error) {
              outcome = "error"
              logger.warn(`[APPLY] Errored on "${job.title}": ${(error as Error).message}`)
            }
            logger.info(`[APPLY] ${outcome.toUpperCase()} — ${job.title} @ ${job.company ?? "?"}`)
            summary.push({ title: job.title, company: job.company, outcome, url: job.id })
            if (outcome === "applied") applied++

            // Naukri's "error while processing your request" toast means the account hit its
            // daily apply cap — stop the entire run; nothing more can be applied to today.
            if (outcome === "daily-limit-reached") {
              logger.warn("[RUN] Exceeded the daily apply limit — visit tomorrow.")
              console.log("\n⛔ Exceeded the daily apply limit. Visit tomorrow.\n")
              break outer
            }
          }
        }
      }
    }

    printRunSummary(considered.length, summary)
    writeManualApplyList(summary)

    // The run is a success as long as it executed; applying to zero is valid (no matches).
    expect(applied).toBeGreaterThanOrEqual(0)
  })
})

/** Outcomes that count as a successful application vs an unsuccessful attempt. */
const SUCCESS_OUTCOMES = new Set(["applied"])
const SKIPPED_OUTCOMES = new Set(["already-applied", "external-skipped"])

/**
 * Prints a clear end-of-run tally to the console: how many jobs were applied to
 * successfully, how many attempts failed, and how many were skipped — plus a per-job list.
 * Uses console.log directly so the summary always prints regardless of LOG_LEVEL.
 */
function printRunSummary(
  consideredCount: number,
  summary: { title: string; company?: string; outcome: string; url?: string }[],
): void {
  const successful = summary.filter((s) => SUCCESS_OUTCOMES.has(s.outcome))
  const skipped = summary.filter((s) => SKIPPED_OUTCOMES.has(s.outcome))
  const unsuccessful = summary.filter((s) => !SUCCESS_OUTCOMES.has(s.outcome) && !SKIPPED_OUTCOMES.has(s.outcome))

  const line = "─".repeat(60)
  console.log(`\n${line}`)
  console.log("  NAUKRI AUTO-APPLY — RUN SUMMARY")
  console.log(line)
  console.log(`  Jobs considered      : ${consideredCount}`)
  console.log(`  ✅ Successfully applied : ${successful.length}`)
  console.log(`  ❌ Unsuccessful        : ${unsuccessful.length}`)
  console.log(`  ⏭️  Skipped             : ${skipped.length} (already applied / external site)`)
  console.log(line)

  if (successful.length) {
    console.log("  Applied:")
    for (const s of successful) console.log(`    ✅ ${s.title}${s.company ? ` @ ${s.company}` : ""}`)
  }
  if (unsuccessful.length) {
    console.log("  Unsuccessful:")
    for (const s of unsuccessful) console.log(`    ❌ [${s.outcome}] ${s.title}${s.company ? ` @ ${s.company}` : ""}`)
  }
  if (skipped.length) {
    console.log("  Skipped:")
    for (const s of skipped) console.log(`    ⏭️  [${s.outcome}] ${s.title}${s.company ? ` @ ${s.company}` : ""}`)
  }
  console.log(`${line}\n`)
}

/**
 * Writes the URLs of jobs that were SKIPPED because they apply on the company's own site
 * ("external-skipped") to a timestamped text file under `output/`, so they can be applied to
 * manually. Each line is "Title @ Company — URL". Does nothing when there are no such jobs.
 */
function writeManualApplyList(summary: { title: string; company?: string; outcome: string; url?: string }[]): void {
  const external = summary.filter((s) => s.outcome === "external-skipped" && s.url)
  if (external.length === 0) return

  const dir = join(process.cwd(), "output")
  mkdirSync(dir, { recursive: true })
  // e.g. manual-apply-external-2026-06-16T18-20-05.txt — sortable, filesystem-safe timestamp.
  const stamp = new Date().toISOString().replace(/:/g, "-").replace(/\..+$/, "")
  const file = join(dir, `manual-apply-external-${stamp}.txt`)

  const header = [
    "Jobs that apply on the company's own site (external) — apply to these manually.",
    `Generated: ${new Date().toLocaleString()}`,
    `Count: ${external.length}`,
    "─".repeat(60),
    "",
  ]
  const lines = external.map((s) => `${s.title}${s.company ? ` @ ${s.company}` : ""}\n${s.url}\n`)
  writeFileSync(file, header.concat(lines).join("\n"), "utf8")

  console.log(`\n  📝 ${external.length} external-apply job URL(s) saved for manual apply:`)
  console.log(`     ${file}`)
  for (const s of external) console.log(`       • ${s.title}${s.company ? ` @ ${s.company}` : ""} — ${s.url}`)
  console.log("")
}

/**
 * Opens the job's detail page DIRECTLY by its scraped URL in a fresh tab, runs the apply
 * flow, then closes the tab. Navigating by URL (instead of clicking the result tile) is
 * deterministic — it avoids the popup/new-tab timing that previously caused the apply
 * button to be checked before the SPA had rendered it, and it leaves the search tab intact.
 */
async function applyToJob(
  context: import("@playwright/test").BrowserContext,
  job: ScrapedJob,
  skipExternal: boolean,
  chatbot: ChatbotProfile,
): Promise<string> {
  const url = job.id // scrapeTile stores the title link href (absolute job-listings URL) here
  if (!url || !/^https?:\/\//.test(url)) {
    logger.warn(`[APPLY] No usable detail URL for "${job.title}" — cannot open.`)
    return "not-found"
  }

  const page = await context.newPage()
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 })
    const applyPage = new JobApplyPage(page)
    return await applyPage.apply(skipExternal, chatbot)
  } finally {
    await page.close().catch(() => undefined)
  }
}