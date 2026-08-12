/**
 * Global Playwright setup: logs into naukri.com once for the configured account and
 * saves the resulting storage state for every spec to reuse. Mirrors the team-hub-e2e
 * globalAuth.setup.ts responsibilities, adapted to Naukri's single-account login.
 *
 * - Skips the login when a valid storage-state file already exists (unless AUTH_REFRESH=true).
 * - Picks the browser engine of the first non-setup project so the saved state matches the run.
 */
import { chromium, firefox, webkit, type BrowserType, type FullConfig } from "@playwright/test"
import * as fs from "fs"
import * as path from "path"
import { DEFAULT_BROWSER_CONTEXT_OPTIONS, DEFAULT_LAUNCH_OPTIONS } from "../support/browserViewport"
import { getNaukriAccount, getPrimaryCredentialKey, resolveAuthStateDir, resolveAuthStatePath } from "../support/credentials"
import { NaukriLogin } from "../pom/NaukriLogin"
import { logger } from "../support/logger"

const launchers: Record<string, BrowserType> = { chromium, firefox, webkit }

function resolveBrowserName(config: FullConfig): "chromium" | "firefox" | "webkit" {
  const project = config.projects.find((p) => p.name !== "setup")
  const name = project?.use?.browserName
  return name === "firefox" || name === "webkit" ? name : "chromium"
}

function resolveHeadless(config: FullConfig): boolean {
  const project = config.projects.find((p) => p.name !== "setup")
  if (typeof project?.use?.headless === "boolean") return project.use.headless
  if (typeof config.use?.headless === "boolean") return config.use.headless
  return process.env.HEADLESS?.toLowerCase() !== "false"
}

function ensureDir(dir: string): void {
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  fs.mkdirSync(dir, { recursive: true })
}

async function loginAndSaveState(browser: ReturnType<BrowserType['launch']>, account: ReturnType<typeof getNaukriAccount>, statePath: string): Promise<void> {
  const context = await browser.newContext({ ...DEFAULT_BROWSER_CONTEXT_OPTIONS })
  try {
    const page = await context.newPage()
    const login = new NaukriLogin(page)
    await login.login({ account })

    ensureDir(path.dirname(statePath))
    await context.storageState({ path: statePath })
    logger.ok(`[AUTH_SETUP] Saved storage state to ${statePath}`)
  } finally {
    await context.close().catch(() => undefined)
  }
}

async function globalSetup(config: FullConfig): Promise<void> {
  const key = getPrimaryCredentialKey()
  const statePath = resolveAuthStatePath(key)
  ensureDir(resolveAuthStateDir())

  const refresh = ["true", "1", "yes"].includes((process.env.AUTH_REFRESH ?? "").trim().toLowerCase())
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  if (!refresh && fs.existsSync(statePath)) {
    logger.info(`[AUTH_SETUP] Reusing existing storage state at ${statePath} (set AUTH_REFRESH=true to force re-login).`)
    return
  }

  const account = getNaukriAccount(key)
  const browserName = resolveBrowserName(config)
  const headless = resolveHeadless(config)
  logger.info(`[AUTH_SETUP] Logging into Naukri with ${browserName} (headless=${String(headless)})`)

  let browser = await launchers[browserName].launch({ headless, ...DEFAULT_LAUNCH_OPTIONS })
  try {
    try {
      await loginAndSaveState(browser, account, statePath)
    } catch (error) {
      if (headless) {
        logger.warn("[AUTH_SETUP] Headless login failed; retrying with headed browser.")
        await browser.close()
        browser = await launchers[browserName].launch({ headless: false, ...DEFAULT_LAUNCH_OPTIONS })
        await loginAndSaveState(browser, account, statePath)
      } else {
        throw error
      }
    }
  } finally {
    await browser.close().catch(() => undefined)
  }
}

export default globalSetup