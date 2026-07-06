// Playwright fixtures that hand specs a pre-authenticated Naukri page backed by stored
// auth state. Mirrors the team-hub-e2e authFixtures contract: an `authenticatedPage`
// fixture, reusable storage state, and self-healing one-shot login if the state file is
// missing (so a fresh clone / cleaned auth-states folder just works).
import { chromium, test as base, type Page, type BrowserContext } from "@playwright/test"
import * as fs from "fs"
import * as path from "path"
import { DEFAULT_BROWSER_CONTEXT_OPTIONS, DEFAULT_LAUNCH_OPTIONS } from "../support/browserViewport"
import {
  getNaukriAccount,
  getPrimaryCredentialKey,
  resolveAuthStatePath,
  type CredentialKey,
} from "../support/credentials"
import { NaukriLogin } from "../pom/NaukriLogin"
import { logger } from "../support/logger"

/** In-flight logins keyed by credential so parallel workers share one login, not many. */
const inFlightLogins = new Map<CredentialKey, Promise<void>>()

/** One-shot login that persists storage state to `targetPath`. */
async function generateStorageStateForKey(key: CredentialKey, targetPath: string): Promise<void> {
  const account = getNaukriAccount(key)
  logger.info(`[AUTH_AUTOLOGIN:${key}] Storage state missing — performing one-time login.`)
  const headless = process.env.HEADLESS?.toLowerCase() !== "false"
  const browser = await chromium.launch({ headless, ...DEFAULT_LAUNCH_OPTIONS })
  try {
    const context = await browser.newContext({ ...DEFAULT_BROWSER_CONTEXT_OPTIONS, storageState: undefined })
    const page = await context.newPage()
    await new NaukriLogin(page).login({ account })
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    fs.mkdirSync(path.dirname(targetPath), { recursive: true })
    await context.storageState({ path: targetPath })
    logger.ok(`[AUTH_AUTOLOGIN:${key}] Saved storage state to ${targetPath}`)
    await context.close()
  } finally {
    await browser.close()
  }
}

/** Ensure a storage-state file exists for `key`, creating it via one-shot login if not. */
async function ensureStorageStateExists(key: CredentialKey, statePath: string): Promise<void> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  if (fs.existsSync(statePath)) return
  const existing = inFlightLogins.get(key)
  if (existing) return existing
  const promise = generateStorageStateForKey(key, statePath)
  inFlightLogins.set(key, promise)
  try {
    await promise
  } finally {
    inFlightLogins.delete(key)
  }
}

interface AuthenticatedPageFixtures {
  authAccountKey: CredentialKey
  authenticatedContext: BrowserContext
  authenticatedPage: Page
}

/**
 * `authTest` extends the base test with:
 *  - authAccountKey: which credential profile to use (override per-spec via test.use).
 *  - authenticatedContext / authenticatedPage: a context+page already carrying the
 *    reusable Naukri session, self-healing if the storage state is absent.
 */
export const authTest = base.extend<AuthenticatedPageFixtures>({
  authAccountKey: [getPrimaryCredentialKey(), { option: true }],

  authenticatedContext: async ({ browser, authAccountKey }, use) => {
    const key = authAccountKey.toLowerCase()
    const statePath = resolveAuthStatePath(key)
    await ensureStorageStateExists(key, statePath)
    const context = await browser.newContext({ ...DEFAULT_BROWSER_CONTEXT_OPTIONS, storageState: statePath })
    try {
      await use(context)
    } finally {
      await context.close()
    }
  },

  authenticatedPage: async ({ authenticatedContext }, use) => {
    const page = await authenticatedContext.newPage()
    await use(page)
  },
})

export const expect = authTest.expect
export type AuthTest = typeof authTest