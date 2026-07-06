import type { Locator, Page } from "@playwright/test"

/**
 * Lightweight foundation for all page-object components. Mirrors the team-hub-e2e
 * BaseComponent contract minus the Confluence-iframe duality (Naukri renders on the
 * page directly), so derived POMs share the same helper surface.
 */
export abstract class BaseComponent {
  protected readonly page: Page

  protected constructor(page: Page) {
    this.page = page
  }

  /** Shorthand for scoping a CSS/text selector against the page. */
  protected locator(selector: string): Locator {
    return this.page.locator(selector)
  }

  /** Waits until the provided locator is visible. */
  protected async waitVisible(locator: Locator, timeout = 15_000): Promise<void> {
    await locator.waitFor({ state: "visible", timeout })
  }

  /**
   * Returns the first of several candidate locators that is visible, or undefined.
   * Naukri's markup shifts between A/B variants, so POMs pass an ordered fallback
   * list and act on whichever the live page actually rendered.
   */
  protected async firstVisible(locators: Locator[], timeout = 5_000): Promise<Locator | undefined> {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      for (const candidate of locators) {
        if (await candidate.first().isVisible().catch(() => false)) {
          return candidate.first()
        }
      }
      await this.page.waitForTimeout(250)
    }
    return undefined
  }
}