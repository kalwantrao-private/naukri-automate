import type { Page } from "@playwright/test"
import { BaseComponent } from "./BaseComponent"

/** Establishes common behaviour for full-page objects. */
export abstract class BasePage extends BaseComponent {
  protected constructor(page: Page) {
    super(page)
  }

  /** Navigate to a path/URL and wait for the DOM to be ready. */
  async goto(url: string, timeout = 60_000): Promise<void> {
    await this.page.goto(url, { waitUntil: "domcontentloaded", timeout })
  }
}