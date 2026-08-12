// Page object for the naukri.com email/password login flow and the "am I logged in?"
// check used to validate reusable storage state. Naukri ships several markup variants
// of its login form, so every field uses an ordered fallback list resolved at runtime.
//
// NOTE: selector lists below are seeded from Naukri's known public markup. Once real
// credentials are available, run the Playwright MCP exploration (see README) to confirm
// / tighten these against the live DOM.
import { expect, type Page } from "@playwright/test"
import { BasePage } from "./base/BasePage"
import { logger } from "../support/logger"
import type { NaukriAccount } from "../support/credentials"

export const NAUKRI_LOGIN_URL = "https://www.naukri.com/nlogin/login"
export const NAUKRI_HOME_URL = "https://www.naukri.com/mnjuser/homepage"

export interface NaukriLoginOptions {
  account: NaukriAccount
  /** Where to land after login; defaults to the logged-in homepage. */
  postLoginUrl?: string
}

export class NaukriLogin extends BasePage {
  constructor(page: Page) {
    super(page)
  }

  private usernameField() {
    return [
      this.page.getByPlaceholder(/email id|username|email/i),
      this.page.getByLabel(/email|username|mobile/i),
      this.page.locator('input[autocomplete="username"], input[autocomplete="email"]'),
      this.page.locator('#usernameField'),
      this.page.locator('input[name="email"], input[name="username"], input[name="login"], input[type="email"]'),
      this.page.locator('input[type="text"]').first(),
    ]
  }

  private passwordField() {
    return [
      this.page.getByPlaceholder(/password/i),
      this.page.getByLabel(/password/i),
      this.page.locator('input[autocomplete="current-password"]'),
      this.page.locator('#passwordField'),
      this.page.locator('input[name="password"]'),
      this.page.locator('input[type="password"]'),
    ]
  }

  private submitButton() {
    // Verified live: the primary submit is `button.blue-btn[type=submit]` ("Login");
    // a sibling `button.otpButton` ("Use OTP to Login") must NOT be matched, so the
    // precise class comes first and the exact-name role is the safe fallback.
    return [
      this.page.locator('button.blue-btn[type="submit"]'),
      this.page.getByRole("button", { name: /^login$/i }),
      this.page.locator('button[type="submit"]:not(.otpButton)'),
    ]
  }

  /**
   * Logged-in check: a logged-in URL (verified `naukri.com/mnjuser/...`) OR the global
   * nav profile area being present. The URL signal makes this resilient to nav markup
   * changes; the markers cover cases where we're logged in on a non-mnjuser page.
   */
  async isLoggedIn(): Promise<boolean> {
    if (/naukri\.com\/mnjuser\//i.test(this.page.url())) return true
    const markers = [
      this.page.locator(".nI-gNb-drawer__bars, .nI-gNb-menuItems"),
      this.page.getByRole("link", { name: /view.*profile|complete profile/i }),
      this.page.locator("[class*='nI-gNb-log-reg']").getByText(/jobs|profile/i),
    ]
    const found = await this.firstVisible(markers, 4_000)
    return Boolean(found)
  }

  /** Perform the full email/password login and confirm we reach a logged-in state. */
  async login(options: NaukriLoginOptions): Promise<void> {
    const { account } = options
    const postLoginUrl = options.postLoginUrl ?? NAUKRI_HOME_URL

    logger.info(`[NAUKRI_LOGIN] Navigating to login for "${account.key}"`)
    await this.goto(NAUKRI_LOGIN_URL)

    const username = await this.firstVisible(this.usernameField(), 20_000)
    if (!username) throw new Error("[NAUKRI_LOGIN] Username field not found — login page markup may have changed.")
    await username.fill(account.username)

    const password = await this.firstVisible(this.passwordField(), 10_000)
    if (!password) throw new Error("[NAUKRI_LOGIN] Password field not found — login page markup may have changed.")
    await password.fill(account.password)

    const submit = await this.firstVisible(this.submitButton(), 10_000)
    if (!submit) throw new Error("[NAUKRI_LOGIN] Login button not found — login page markup may have changed.")
    await submit.click()

    // Wait for navigation away from the login page, then verify a logged-in marker.
    await this.page
      .waitForURL((url) => !url.toString().includes("/nlogin/"), { timeout: 45_000 })
      .catch(() => logger.warn("[NAUKRI_LOGIN] URL did not change away from /nlogin in time; verifying markers."))

    const loggedIn = await this.isLoggedIn()
    if (!loggedIn) {
      // Surface a likely error message if Naukri rejected the credentials.
      const errorText = await this.page
        .locator(".server-err, .erLbl, [class*='error']")
        .first()
        .textContent()
        .catch(() => null)
      throw new Error(
        `[NAUKRI_LOGIN] Login did not reach a logged-in state${errorText ? ` (page said: "${errorText.trim()}")` : ""}.`,
      )
    }

    await this.goto(postLoginUrl).catch(() => undefined)
    logger.ok(`[NAUKRI_LOGIN] Logged in as "${account.key}".`)
    await expect(this.page).not.toHaveURL(/\/nlogin\//)
  }
}