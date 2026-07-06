import type { BrowserContextOptions, LaunchOptions } from "@playwright/test"

/** Default desktop resolution used for headless runs. */
export const DEFAULT_VIEWPORT_SIZE = { width: 1920, height: 1080 } as const

/** True when running with a visible browser (HEADLESS=false). */
const isHeaded = process.env.HEADLESS?.toLowerCase() === "false"

/**
 * Shared context options for the manually-created Playwright contexts (auth fixture +
 * global setup). When headed, `viewport: null` lets each page fill the real OS window — paired
 * with the `--start-maximized` launch arg below, you get a full-screen browser. Headless runs
 * keep a deterministic fixed size.
 */
export const DEFAULT_BROWSER_CONTEXT_OPTIONS: BrowserContextOptions = isHeaded
  ? { viewport: null, deviceScaleFactor: undefined }
  : { viewport: DEFAULT_VIEWPORT_SIZE, screen: DEFAULT_VIEWPORT_SIZE, deviceScaleFactor: 1 }

/** Launch options that maximize the window when headed (no effect headless). */
export const DEFAULT_LAUNCH_OPTIONS: LaunchOptions = isHeaded ? { args: ["--start-maximized"] } : {}