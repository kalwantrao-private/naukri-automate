import { defineConfig, devices } from "@playwright/test"
import { loadEnv } from "./src/support/env"
import { resolveAuthStatePath } from "./src/support/credentials"
import { DEFAULT_LAUNCH_OPTIONS } from "./src/support/browserViewport"

// Load .env / .env.local before resolving anything below.
loadEnv()

const headless =
  process.argv.some((arg) => arg === "--headed" || arg === "--headed=true")
    ? false
    : process.env.HEADLESS?.toLowerCase() !== "false"
const authStateFile = resolveAuthStatePath()

const parseTimeout = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

export default defineConfig({
  testDir: "./src/specs",
  outputDir: "./test-results",
  // Job applications mutate real state — run serially to stay polite and deterministic.
  workers: 1,
  fullyParallel: false,
  timeout: parseTimeout(process.env.PLAYWRIGHT_TEST_TIMEOUT, 180_000),
  expect: { timeout: parseTimeout(process.env.PLAYWRIGHT_EXPECT_TIMEOUT, 10_000) },
  globalSetup: "./src/setup/globalAuth.setup.ts",
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL: "https://www.naukri.com",
    headless,
    // Headed → null viewport so pages fill the maximized OS window; headless → fixed size.
    viewport: headless ? { width: 1550, height: 850 } : null,
    launchOptions: DEFAULT_LAUNCH_OPTIONS,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: process.env.SAVE_VIDEO?.toLowerCase() === "on" ? "on" : "retain-on-failure",
    testIdAttribute: "data-testid",
    // CRITICAL: default actionTimeout is 0 (wait forever). Without this, a single
    // non-actionable click/fill (e.g. a disabled chatbot Save) hangs the whole run until the
    // test timeout. A bounded action timeout makes every `.catch()` fallback and the
    // questionnaire no-progress bail actually fire.
    actionTimeout: parseTimeout(process.env.PLAYWRIGHT_ACTION_TIMEOUT, 15_000),
    navigationTimeout: parseTimeout(process.env.PLAYWRIGHT_NAV_TIMEOUT, 45_000),
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], storageState: authStateFile },
    },
  ],
})