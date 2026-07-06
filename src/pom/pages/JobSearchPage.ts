// Page object for Naukri job search + result scraping. Builds search URLs, reads the
// result tiles into structured ScrapedJob objects (consumed by the matcher), and
// paginates. Selectors use ordered fallbacks because Naukri serves multiple SRP variants.
//
// NOTE: confirm/tighten selectors against the live DOM via the Playwright MCP once
// credentials are available (see README → "Explore with Playwright MCP").
import type { Page, Locator } from "@playwright/test"
import { BasePage } from "../base/BasePage"
import { logger } from "../../support/logger"
import type { ScrapedJob } from "../../support/jobMatcher"

export class JobSearchPage extends BasePage {
  constructor(page: Page) {
    super(page)
  }

  /**
   * Build a Naukri SRP URL. Naukri's canonical pattern is:
   *   https://www.naukri.com/<kw-with-dashes>-jobs-in-<location>?k=<kw>&l=<location>
   * We also pass k/l query params which the SPA reliably honours.
   */
  buildSearchUrl(keyword: string, location?: string, page = 1): string {
    const slug = keyword.trim().toLowerCase().replace(/\s+/g, "-")
    const locSlug = location ? `-in-${location.trim().toLowerCase().replace(/\s+/g, "-")}` : ""
    const base = `https://www.naukri.com/${slug}-jobs${locSlug}`
    const params = new URLSearchParams({ k: keyword })
    if (location) params.set("l", location)
    if (page > 1) params.set("pageNo", String(page))
    return `${base}?${params.toString()}`
  }

  async open(keyword: string, location?: string, page = 1): Promise<void> {
    const url = this.buildSearchUrl(keyword, location, page)
    logger.info(`[SEARCH] ${url}`)
    await this.goto(url)
    await this.waitForResults()
  }

  private tileContainer(): Locator {
    // Each result tile across SRP variants.
    return this.page.locator(
      ".srp-jobtuple-wrapper, article.jobTuple, div.jobTuple, [data-job-id], .cust-job-tuple",
    )
  }

  async waitForResults(timeout = 30_000): Promise<void> {
    await this.tileContainer()
      .first()
      .waitFor({ state: "visible", timeout })
      .catch(() => logger.warn("[SEARCH] No result tiles became visible — page may be empty or rate-limited."))
  }

  /** Scrape every visible result tile on the current page into ScrapedJob objects. */
  async scrapeJobs(): Promise<ScrapedJob[]> {
    const tiles = this.tileContainer()
    // Scrape ALL tiles in a single in-page evaluate. This is one round-trip instead of
    // dozens of per-tile locator calls (textContent/count/getAttribute) — the old approach
    // stalled badly on the heavy, lazily-rendering SRP. Pure DOM reads here are instant.
    const jobs = await this.page.evaluate(() => {
      const sels =
        ".srp-jobtuple-wrapper, article.jobTuple, div.jobTuple, [data-job-id], .cust-job-tuple"
      const pick = (el: Element, list: string[]): string | undefined => {
        for (const s of list) {
          const found = el.querySelector(s)
          const text = found?.textContent?.trim()
          if (text) return text
        }
        return undefined
      }
      return Array.from(document.querySelectorAll(sels))
        .map((t) => {
          const a = t.querySelector("a.title, a.jobTitle, .title a, .jobTupleHeader a")
          let href =
            a?.getAttribute("href") ?? t.querySelector("a[href*='/job-listings-']")?.getAttribute("href") ?? undefined
          if (href && href.startsWith("/")) href = `https://www.naukri.com${href}`
          const tags = Array.from(t.querySelectorAll(".tags-gt li, .tag-li, ul.tags li, .chip"))
            .map((x) => x.textContent?.trim() ?? "")
            .filter(Boolean)
          return {
            title: a?.textContent?.trim() ?? "",
            id: href,
            company: pick(t, [".comp-name", "a.subTitle", ".companyInfo .name"]),
            location: pick(t, [".loc", ".locWdth", ".location span", "[class*='loc']"]),
            experienceText: pick(t, [".exp", ".expwdth", ".experience span", "[class*='exp']"]),
            description: pick(t, [".job-desc", ".job-description", ".jobDescription"]),
            tags,
          }
        })
        .filter((j) => j.title)
    })
    logger.info(`[SEARCH] Scraped ${jobs.length} job(s) on this page.`)
    return jobs
  }

  /** Returns the per-tile Apply control locator for the job at the given index. */
  tileApplyButton(index: number): Locator {
    return this.tileContainer().nth(index).getByRole("link", { name: /apply/i })
  }

  /** Locator for a job tile's title link by index (used to open the detail page). */
  tileTitleLink(index: number): Locator {
    return this.tileContainer().nth(index).locator("a.title, a.jobTitle, .title a").first()
  }
}