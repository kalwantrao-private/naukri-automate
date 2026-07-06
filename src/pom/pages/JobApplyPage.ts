// Page object that drives the actual "apply" action on a Naukri job detail page,
// including the post-apply chatbot questionnaire Naukri shows for most jobs.
//
// Selectors and flow here were verified live against naukri.com via the Playwright MCP:
//  - In-site apply button:  #apply-button (two render — sticky + inline; use .first())
//  - External apply:        #company-site-button ("Apply on company site")
//  - Chatbot drawer:        .chatbot_DrawerContentWrapper / [class*="chatbot"]
//  - Free-text answer:      div.textArea[contenteditable="true"]  (NOT an <input>)
//  - Single-choice answers: .chipMsg / radio labels
//  - Save / send answer:    div.sendMsg  (a <div>; carries "disabled" until answered)
//  - Success:               navigation to /myapply/saveApply with multiApplyResp ...:200
import type { Page, Locator } from "@playwright/test"
import { BaseComponent } from "../base/BaseComponent"
import { logger } from "../../support/logger"

export type ApplyOutcome =
  | "applied"
  | "already-applied"
  | "external-skipped"
  | "needs-questionnaire-failed"
  | "submit-unconfirmed"
  | "daily-limit-reached"
  | "not-found"

/** Drives how the chatbot questionnaire is answered. */
export interface ChatbotProfile {
  /** Candidate's total years of experience — used for generic "years" questions. */
  totalYears: number
  /** Skills the candidate actually has; a "years in <skill>" question for an unknown skill answers 0. */
  skills: string[]
  /** Preferred locations — used to tick the right cities in "where can you relocate?" checkbox questions. */
  locations?: string[]
  /** Free-text answer for "current location" questions (e.g. "Vadodara"). */
  currentLocation?: string
  /** Free-text answer for "preferred location" questions (e.g. "Anywhere in India"). */
  preferredLocationAnswer?: string
  noticeDays?: string
  currentCtc?: string
  expectedCtc?: string
  /** Date of birth answer for DOB questions, in dd/mm/yyyy (e.g. "05/04/1994"). */
  dateOfBirth?: string
  /** Middle name answer (e.g. "Anil"). */
  middleName?: string
  /** Fallback for anything we can't classify. */
  defaultAnswer?: string
}

/**
 * Result of answering a choice (radio/checkbox) question.
 *  - "none"         → no options present; caller answers free-text instead.
 *  - "unanswerable" → options exist but none map to the profile; caller should skip the job.
 *  - "answered"     → option(s) selected; `reselect` re-ticks them for submit retries.
 */
type ChoiceResult =
  | { status: "none" }
  | { status: "unanswerable" }
  | { status: "answered"; reselect: () => Promise<void> }

export class JobApplyPage extends BaseComponent {
  constructor(page: Page) {
    super(page)
  }

  private applyButton(): Locator {
    // IMPORTANT: Naukri renders TWO #apply-button elements (inline + sticky header); only one is
    // visible at a time. Target `:visible` so we never wait on / click the hidden duplicate
    // (which caused "apply button not clicking" → not-found on some jobs).
    return this.page
      .locator("#apply-button:visible, .apply-button:visible")
      .or(this.page.getByRole("button", { name: /^apply$/i }))
  }

  private externalApplyButton(): Locator {
    return this.page
      .locator("#company-site-button:visible, .company-site-button:visible")
      .or(this.page.getByRole("link", { name: /company site/i }))
  }

  private alreadyAppliedMarker(): Locator {
    return this.page.getByText(/you have already applied|already applied|applied on/i)
  }

  /**
   * Naukri shows "There was an error while processing your request, please try again later"
   * as a toast once the account hits its daily apply cap. When this appears, applying more is
   * futile for the rest of the day — the run should stop immediately rather than keep trying.
   */
  private dailyLimitMarker(): Locator {
    return this.page
      .getByText("There was an error while processing your request, please try again later", { exact: false })
      .or(this.page.getByText(/error while processing your request.*try again later/i))
  }

  /** True if the daily-apply-limit error toast is currently shown. */
  private async hasDailyLimitError(): Promise<boolean> {
    return this.dailyLimitMarker().first().isVisible().catch(() => false)
  }

  /** True once the apply succeeded (confirmation page or success toast). */
  private async isApplied(): Promise<boolean> {
    if (/\/myapply\/saveApply/i.test(this.page.url())) return true
    const title = await this.page.title().catch(() => "")
    if (/apply confirmation/i.test(title)) return true
    if (await this.alreadyAppliedMarker().first().isVisible().catch(() => false)) return true
    return this.page
      .getByText(/successfully applied|application sent|you have applied/i)
      .first()
      .isVisible()
      .catch(() => false)
  }

  /** Poll isApplied() until true or the timeout elapses (Naukri submits async). */
  private async waitForApplied(timeout = 15_000): Promise<boolean> {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      if (await this.isApplied()) return true
      await this.page.waitForTimeout(500)
    }
    return false
  }

  /**
   * Wait for the job-detail page to actually render an apply control before deciding.
   * Naukri's detail page is a heavy SPA — the apply button appears after hydration, so an
   * instant isVisible() check (the old bug) wrongly reported "no apply button" and skipped
   * every job. Races the three terminal states and returns which one rendered.
   */
  private async waitForApplyControls(timeout = 12_000): Promise<"internal" | "external" | "already" | "none"> {
    const result = await Promise.race([
      this.applyButton().first().waitFor({ state: "visible", timeout }).then(() => "internal" as const).catch(() => null),
      this.externalApplyButton().first().waitFor({ state: "visible", timeout }).then(() => "external" as const).catch(() => null),
      this.alreadyAppliedMarker().first().waitFor({ state: "visible", timeout }).then(() => "already" as const).catch(() => null),
    ])
    return result ?? "none"
  }

  /**
   * Attempt to apply on the currently open job detail page.
   * @param skipExternal when true, "Apply on company site" jobs are skipped (no redirect).
   * @param profile      answers used for the post-apply chatbot questionnaire.
   */
  async apply(skipExternal: boolean, profile: ChatbotProfile): Promise<ApplyOutcome> {
    // Wait for the page to actually render an apply control (fixes the instant-check bug).
    const control = await this.waitForApplyControls()

    if (control === "already") {
      logger.info("[APPLY] Already applied to this job — skipping.")
      return "already-applied"
    }
    if (control === "external") {
      if (skipExternal) {
        logger.info("[APPLY] External 'Apply on company site' — skipping per preferences.")
        return "external-skipped"
      }
      // Not skipping externals but we don't drive third-party sites — report as not-found.
      logger.warn("[APPLY] External apply only; in-site automation not possible.")
      return "not-found"
    }
    if (control === "none") {
      logger.warn("[APPLY] No apply control rendered on this job detail page.")
      return "not-found"
    }

    // Click Apply and CONFIRM it actually did something. Naukri's apply button frequently
    // renders before its click handler is bound, so a single click is silently swallowed on
    // some jobs (the "works on some, not others" flakiness). Re-click until an effect appears.
    const triggered = await this.clickApplyUntilEffect()

    // Hitting the daily apply cap surfaces as a generic error toast right after the apply click.
    // Check it BEFORE the not-found branch: when the cap is hit none of the normal "effects"
    // appear, so `triggered` is false — returning not-found here would mask the real reason.
    if (await this.hasDailyLimitError()) {
      logger.warn("[APPLY] Daily apply limit error detected immediately after apply.")
      return "daily-limit-reached"
    }
    if (!triggered) {
      logger.warn("[APPLY] Apply button clicked but nothing happened after retries.")
      return "not-found"
    }

    // Some jobs apply instantly (no questionnaire); others open the chatbot. Handle both,
    // then REQUIRE a real confirmation before counting it as applied.
    const questionnaire = await this.handleChatbot(profile)

    // When the chatbot showed questions, keep polling for confirmation long enough that a person
    // can finish answering/submitting by hand if the automation couldn't detect or submit an
    // answer — at least 120s (configurable via CHATBOT_CONFIRM_TIMEOUT_MS). Polling
    // short-circuits the instant Naukri confirms, so a successful auto-apply (or a quick manual
    // finish) still returns straight away without burning the whole window. Instant applies (no
    // chatbot) keep the short confirm wait.
    let confirmTimeoutMs = 15_000
    if (questionnaire.appeared) {
      confirmTimeoutMs = Math.max(Number(process.env.CHATBOT_CONFIRM_TIMEOUT_MS || 120_000), 120_000)
      if (!(await this.isApplied())) {
        logger.warn(
          `[APPLY] Questionnaire not auto-confirmed yet — staying on the chatbot for up to ${Math.round(
            confirmTimeoutMs / 1000,
          )}s so you can finish answering/submitting it manually.`,
        )
      }
    }
    const confirmed = await this.waitForApplied(confirmTimeoutMs)

    if (confirmed) {
      logger.ok("[APPLY] Application submitted (confirmed).")
      return "applied"
    }
    // The cap can also surface only after the questionnaire is submitted.
    if (await this.hasDailyLimitError()) {
      logger.warn("[APPLY] Daily apply limit error detected after questionnaire.")
      return "daily-limit-reached"
    }
    if (!questionnaire.ok) {
      logger.warn("[APPLY] Questionnaire could not be completed — not submitted.")
      return "needs-questionnaire-failed"
    }
    logger.warn("[APPLY] Apply clicked but no submission confirmation detected.")
    return "submit-unconfirmed"
  }

  /**
   * Click the Apply button and wait for a real effect (chatbot drawer opens, OR the page
   * navigates to the apply-confirmation, OR an "already applied" marker shows). If nothing
   * happens within a few seconds the click was swallowed (handler not yet bound / overlay),
   * so scroll it into view and click again, up to `maxTries`. This is what makes apply
   * reliable across jobs instead of working on some and silently failing on others.
   */
  private async clickApplyUntilEffect(maxTries = 4): Promise<boolean> {
    for (let attempt = 1; attempt <= maxTries; attempt++) {
      const button = this.applyButton().first()
      await button.scrollIntoViewIfNeeded().catch(() => undefined)
      await button.click().catch(() => undefined)

      const effect = await Promise.race([
        this.chatbotDrawer().first().waitFor({ state: "visible", timeout: 4_000 }).then(() => true).catch(() => false),
        this.page.waitForURL(/\/myapply\/saveApply/i, { timeout: 4_000 }).then(() => true).catch(() => false),
        this.alreadyAppliedMarker().first().waitFor({ state: "visible", timeout: 4_000 }).then(() => true).catch(() => false),
        // The daily-limit error toast is also a terminal "effect": it means the click DID register
        // but the server refused it. Race it too so we stop retrying and surface it immediately
        // (otherwise no effect appears and the click loop falsely reports "nothing happened").
        this.dailyLimitMarker().first().waitFor({ state: "visible", timeout: 4_000 }).then(() => true).catch(() => false),
      ])
      if (effect) return true
      logger.debug(`[APPLY] No effect after click attempt ${attempt}/${maxTries}; retrying.`)
    }
    return false
  }

  private chatbotDrawer(): Locator {
    return this.page.locator(".chatbot_DrawerContentWrapper, [class*='chatbot'][class*='Drawer'], [class*='chatbot']")
  }

  /**
   * Answer Naukri's post-apply chatbot. Reads each bot question, answers single-choice
   * questions by picking the first chip, and free-text questions by typing a value derived
   * from the question text + candidate profile. Loops Save/Next until the drawer closes or
   * the confirmation page appears. Returns `appeared` (whether the chatbot drawer ever showed)
   * and `ok` (false only if the questionnaire is clearly stuck) — the caller uses `appeared` to
   * decide whether to keep the chatbot open for a manual-answer window.
   */
  private async handleChatbot(profile: ChatbotProfile, maxSteps = 10): Promise<{ appeared: boolean; ok: boolean }> {
    const drawer = this.chatbotDrawer()
    // Some applies are instant (no questionnaire); others take several seconds to pop the
    // chatbot drawer. Wait generously (configurable) so a slow drawer isn't mistaken for an
    // instant apply. If it truly never appears, treat as instant and let confirmation decide.
    const appearTimeout = Number(process.env.CHATBOT_APPEAR_TIMEOUT_MS || 20_000)
    const appeared = await drawer
      .first()
      .waitFor({ state: "visible", timeout: appearTimeout })
      .then(() => true)
      .catch(() => false)
    if (!appeared) return { appeared: false, ok: true }
    logger.info("[APPLY] Chatbot questionnaire detected — answering.")

    let lastQuestion = ""
    let stuckCount = 0
    for (let step = 0; step < maxSteps; step++) {
      if (await this.isApplied()) return { appeared: true, ok: true }
      if (!(await drawer.first().isVisible().catch(() => false))) return { appeared: true, ok: true }

      const question = await this.currentQuestion()
      // No-progress guard: if the same question persists across iterations, the answer is
      // not being accepted — bail after a couple of tries rather than looping the full budget.
      if (question && question === lastQuestion) {
        if (++stuckCount >= 2) {
          logger.warn(`[APPLY] No progress on question "${question.slice(0, 60)}" — skipping job.`)
          return { appeared: true, ok: false }
        }
      } else {
        stuckCount = 0
      }
      lastQuestion = question

      const choice = await this.answerChoice(question, profile)
      if (choice.status === "unanswerable") {
        logger.warn(`[APPLY] Single-choice question not answerable from profile — skipping job: "${question.slice(0, 60)}"`)
        return { appeared: true, ok: false }
      }

      // Build a closure that RE-APPLIES the answer (re-tick the radio/checkbox, or re-type the
      // free text). submitAndAdvance calls it on each retry so a radio that didn't register the
      // first time is re-selected before we click Save again.
      let reapply: () => Promise<void>
      if (choice.status === "none") {
        await this.answerFreeText(question, profile)
        reapply = () => this.answerFreeText(question, profile)
      } else {
        reapply = choice.reselect
      }
      // Submit and VERIFY the chatbot advanced. Handles the timing race where the Save button
      // (a sibling `.send` is `.disabled` until the answer registers) is clicked too early and
      // silently no-ops, and the case where Enter is what advances a free-text answer.
      await this.submitAndAdvance(question, choice.status === "none", reapply)
    }

    if (await this.isApplied()) return { appeared: true, ok: true }
    if (await drawer.first().isVisible().catch(() => false)) {
      logger.warn("[APPLY] Questionnaire still open after max steps — skipping job.")
      return { appeared: true, ok: false }
    }
    return { appeared: true, ok: true }
  }

  /** The latest bot question text shown in the chatbot drawer. */
  private async currentQuestion(): Promise<string> {
    const msgs = this.page.locator(
      ".chatbot_DrawerContentWrapper [class*='botMsg'], [class*='chatbot'] [class*='botItem'], [class*='chatbot'] [class*='msg']",
    )
    const count = await msgs.count().catch(() => 0)
    if (count === 0) return ""
    return ((await msgs.nth(count - 1).textContent().catch(() => "")) ?? "").trim()
  }

  /**
   * Handle a choice question (multi-select checkbox OR single-select radio/chip).
   * Returns a {@link ChoiceResult}:
   *  - "none"         → no options present; caller should answer free-text.
   *  - "answered"     → option(s) confidently chosen and clicked; carries a `reselect` closure
   *                     so the submit retry loop can re-tick them.
   *  - "unanswerable" → options exist but none map to the candidate profile (a specific
   *                     certification/language, or a city the candidate didn't list); caller
   *                     should SKIP the job rather than submit a false/unwanted answer.
   *
   * Verified live against three real Naukri widgets:
   *  - radio:    `label.ssrc__label`  (single-select; clicking the label checks it)
   *  - checkbox: `label.mcc__label`   (multi-select, e.g. "cities you can relocate to")
   * Clicking the label is what enables the Save button.
   */
  private async answerChoice(
    question: string,
    profile: ChatbotProfile,
  ): Promise<ChoiceResult> {
    // Checkboxes are multi-select (`label.mcc__label`); radios/chips are single-select.
    const checks = this.page.locator("[class*='chatbot'] label.mcc__label")
    const radios = this.page.locator(
      "[class*='chatbot'] label.ssrc__label, [class*='chatbot'] .ssc-chip, " +
        "[class*='chatbot'] .chatbot_MultipleRadioButton label, [class*='chatbot'] [class*='Chip']",
    )
    const cbCount = await checks.count().catch(() => 0)
    const rbCount = cbCount > 0 ? 0 : await radios.count().catch(() => 0)
    if (cbCount === 0 && rbCount === 0) return { status: "none" }

    const isMulti = cbCount > 0
    const opts = isMulti ? checks : radios
    const total = isMulti ? cbCount : rbCount
    const texts: string[] = []
    for (let i = 0; i < total; i++) {
      texts.push(((await opts.nth(i).textContent().catch(() => "")) ?? "").trim())
    }
    const valid = texts.map((t, i) => ({ t, i })).filter((o) => o.t.length > 0)
    if (valid.length === 0) return { status: "none" }

    const picks = this.chooseOptions(question, valid, profile, isMulti)
    if (picks.length === 0) return { status: "unanswerable" }
    // Re-clickable selection: ticking the label is what enables Save, but the click is
    // sometimes swallowed before the widget is interactive. Expose it as a closure so the
    // submit retry loop can re-select the same option(s) before each Save attempt.
    //
    // CRITICAL: this MUST be idempotent. The submit retry loop calls it again before every Save
    // attempt — and clicking an ALREADY-ticked checkbox toggles it back OFF, which disabled Save
    // again and stalled the questionnaire (the "breaking on checkbox, Save never clicked" bug).
    // So we read each option's input state and only click the ones that aren't already selected.
    const reselect = async () => {
      for (const idx of picks) {
        const opt = opts.nth(idx)
        const input = opt.locator("input[type='checkbox'], input[type='radio']").first()
        const checked = await input.isChecked().catch(() => null)
        if (checked === true) continue // already selected — clicking again would deselect it
        await opt.scrollIntoViewIfNeeded().catch(() => undefined)
        await opt.click().catch(() => undefined)
      }
    }
    await reselect()
    return { status: "answered", reselect }
  }

  /**
   * Classify a skill-specific question ("…experience in/with <skill>?", "do you know <skill>?").
   *  - null  → not skill-specific (general experience / availability / etc.)
   *  - true  → skill-specific AND the candidate lists that skill
   *  - false → skill-specific but the candidate does NOT have that skill
   * Used to keep answers honest: an unlisted skill gets 0 / No / skip instead of claiming years.
   */
  private questionSkill(q: string, profile: ChatbotProfile): boolean | null {
    const m = q.match(
      /(?:experience|worked|proficien\w*|knowledge|hands[\s-]?on|skilled|expertise|familiar|know)\s+(?:do you have\s+)?(?:in|with|on|of|using)\s+(.+?)[?.!]*\s*$/i,
    )
    if (!m) return null
    const skill = m[1].trim().toLowerCase()
    if (!skill) return null
    return profile.skills.some((s) => {
      const sl = s.toLowerCase()
      return skill.includes(sl) || sl.includes(skill)
    })
  }

  /** Affirmative questions where "Yes" is the desired default (interview availability, relocation, …). */
  private isAffirmative(q: string): boolean {
    return /(face[\s-]*to[\s-]*face|f2f|in[\s-]*person|willing to|ready to|available for|availability|comfortable|can you join|able to join|immediate joiner|open to|do you have|are you (ok|comfortable|available|willing|able|open|ready))/i.test(
      q,
    )
  }

  /** Questions asking about city/location (handled by matching preferred locations). */
  private isLocationQuestion(q: string): boolean {
    return /(city|cities|\blocation\b|relocat|based (in|out)|where are you|which location|preferred location)/i.test(q)
  }

  /**
   * Decide which option index(es) to select. Returns [] when the question can't be answered
   * from the profile (so the caller skips rather than fabricating). Order of rules:
   *  1. Affirmative question with a Yes option → Yes (interview/relocation defaults).
   *  2. Plain Yes/No → Yes (or No for negatively-phrased: gap/bond/backlog).
   *  3. Location question → option(s) matching preferred locations.
   *  4. Experience/years → the range band that fits the candidate's years.
   *  5. Multi-select skills → options matching the candidate's skills.
   */
  private chooseOptions(
    question: string,
    valid: { t: string; i: number }[],
    profile: ChatbotProfile,
    isMulti: boolean,
  ): number[] {
    const q = question.toLowerCase()
    const yes = valid.find((o) => /^yes\b/i.test(o.t))
    const no = valid.find((o) => /^no\b/i.test(o.t))

    // 1 + 2) Yes/No questions.
    if (yes || no) {
      const negative = /gap|career break|\bbond\b|backlog|arrears/.test(q)
      if (negative) return no ? [no.i] : yes ? [yes.i] : []
      // Skill-specific "do you have experience in <X>?" → honest No when the skill isn't ours.
      if (this.questionSkill(q, profile) === false) return no ? [no.i] : []
      if (this.isAffirmative(q) && yes) return [yes.i]
      const pick = yes ?? no
      return pick ? [pick.i] : []
    }

    // 3) Location — tick every matching preferred city (multi) or the first match (single).
    if (this.isLocationQuestion(q)) {
      const locs = (profile.locations ?? []).map((l) => l.toLowerCase()).filter(Boolean)
      const matched = valid
        .filter((o) => locs.some((l) => o.t.toLowerCase().includes(l) || l.includes(o.t.toLowerCase())))
        .map((o) => o.i)
      if (matched.length) return isMulti ? matched : [matched[0]]
      return []
    }

    // 4) Experience bands. Use 0 years for a skill the candidate doesn't have (honest), else total.
    if (/year|experience|\bexp\b/.test(q)) {
      const yrs = this.questionSkill(q, profile) === false ? 0 : profile.totalYears
      const covering = valid.find((o) => {
        const r = this.rangeOf(o.t)
        return r && yrs >= r.min && yrs <= r.max
      })
      if (covering) return [covering.i]
      const eligible = valid
        .map((o) => ({ ...o, r: this.rangeOf(o.t) }))
        .filter((o) => o.r && yrs >= o.r.min)
        .sort((a, b) => (b.r as { min: number }).min - (a.r as { min: number }).min)
      if (eligible.length) return [eligible[0].i]
      // No band fits (e.g. lowest band is "2-5" but we must answer 0) → skip rather than overclaim.
    }

    // 5) Multi-select skills.
    if (isMulti) {
      const skills = profile.skills.map((s) => s.toLowerCase())
      const matched = valid
        .filter((o) => skills.some((s) => o.t.toLowerCase().includes(s) || s.includes(o.t.toLowerCase())))
        .map((o) => o.i)
      if (matched.length) return matched
    }

    // 6) Fallback: options that ARE preferred cities, even when the question isn't phrased as a
    //    location question (e.g. "Would you be open to working from the office in Pune/Vadodara?").
    const locs = (profile.locations ?? []).map((l) => l.toLowerCase()).filter(Boolean)
    const locOpts = valid.filter((o) => locs.some((l) => o.t.toLowerCase().includes(l))).map((o) => o.i)
    if (locOpts.length) return isMulti ? locOpts : [locOpts[0]]

    return []
  }

  /** Parse a numeric range out of an option label like "5-10 years" / "5+" / "More than 7". */
  private rangeOf(text: string): { min: number; max: number } | null {
    const nums = [...text.matchAll(/(\d{1,2})/g)].map((m) => Number(m[0]))
    if (nums.length === 0) return null
    if (nums.length === 1) return { min: nums[0], max: /\+|more than|above|over/i.test(text) ? 99 : nums[0] }
    return { min: Math.min(nums[0], nums[1]), max: Math.max(nums[0], nums[1]) }
  }

  /** Type a value into the contenteditable answer box, derived from the question. */
  private async answerFreeText(question: string, profile: ChatbotProfile): Promise<void> {
    const answer = this.answerFor(question, profile)

    // Date questions (e.g. DOB) frequently render a real date field instead of the
    // contenteditable box. A native <input type="date"> won't accept "05/04/1994" typed
    // character-by-character, so fill it in the ISO format it expects; a text datepicker takes
    // the dd/mm/yyyy string directly.
    const dateInput = this.page
      .locator("[class*='chatbot'] input[type='date'], [class*='chatbot'] input[class*='date'], [class*='chatbot'] input[placeholder*='/']")
      .first()
    if (await dateInput.isVisible().catch(() => false)) {
      const type = (await dateInput.getAttribute("type").catch(() => null)) ?? "text"
      const value = type === "date" ? this.toIsoDate(answer) : answer
      await dateInput.fill(value).catch(async () => {
        await dateInput.click().catch(() => undefined)
        await dateInput.pressSequentially(answer, { delay: 20 }).catch(() => undefined)
      })
      return
    }

    const input = this.page
      .locator("div.textArea[contenteditable='true'], [class*='chatbot'] [contenteditable='true']")
      .or(this.page.locator("[class*='chatbot'] textarea, [class*='chatbot'] input[type='text']"))
      .first()
    if (!(await input.isVisible().catch(() => false))) return

    // Focus, clear any residual text via the keyboard, then type. We do NOT use fill(""): on
    // Naukri's contenteditable that left the input in a state where Save never enabled. Typing
    // character-by-character fires the input events that enable submission (verified live).
    await input.click().catch(() => undefined)
    await input.press("ControlOrMeta+a").catch(() => undefined)
    await input.press("Delete").catch(() => undefined)
    await input.pressSequentially(answer, { delay: 20 }).catch(async () => {
      await this.page.keyboard.type(answer).catch(() => undefined)
    })
  }

  /**
   * Click the chatbot Save/send control. CRITICAL: target the exact `.sendMsg` button —
   * NOT a `[class*='sendMsg']` substring match, which also matches the wrapper
   * `div.sendMsgbtn_container` (DOM-first), so clicking it never submits the answer and the
   * questionnaire stalls (the "submit-unconfirmed" bug). Verified live: the precise
   * `div.sendMsg` submits and advances to the confirmation page.
   */
  private async clickSave(): Promise<boolean> {
    // Click the precise visible `.sendMsg` button (NOT a `[class*='sendMsg']` substring, which
    // also matches the wrapper `div.sendMsgbtn_container` and never submits).
    const save = this.page
      .locator("[class*='chatbot'] .sendMsg:visible")
      .or(this.page.getByRole("button", { name: /^(save|next|submit|continue)$/i }))
      .first()
    if (await save.isVisible().catch(() => false)) {
      await save.click().catch(() => undefined)
      return true
    }
    return false
  }

  /**
   * Submit the current answer and confirm the chatbot actually moved on. Naukri only enables
   * the Save button (it toggles a sibling `.send.disabled`) once the answer registers, so a
   * single click is frequently swallowed and the questionnaire stalls.
   *
   * This retries on a TIME BUDGET (recursive timeout) rather than a fixed count: on each pass it
   * (1) re-applies the answer — re-ticks the radio/checkbox or re-types the free text — via
   * `reapply`, (2) waits for Save to enable (disabled marker clears), (3) clicks Save, (4) checks
   * the chatbot advanced, and (5) falls back to Enter. It keeps retrying until the question
   * changes / the app confirms, or `CHATBOT_SUBMIT_TIMEOUT_MS` (default 15s) elapses.
   */
  private async submitAndAdvance(
    prevQuestion: string,
    isFreeText: boolean,
    reapply?: () => Promise<void>,
  ): Promise<boolean> {
    const timeout = Number(process.env.CHATBOT_SUBMIT_TIMEOUT_MS || 30_000)
    return this.submitRetry(prevQuestion, isFreeText, reapply, Date.now() + timeout, 0)
  }

  /**
   * One recursive submit attempt, bounded by `deadline`. Recurses (instead of looping) so each
   * retry is an explicit attempt: re-apply the answer, click Save, verify advance, else Enter,
   * else recurse until the deadline passes.
   */
  private async submitRetry(
    prevQuestion: string,
    isFreeText: boolean,
    reapply: (() => Promise<void>) | undefined,
    deadline: number,
    attempt: number,
  ): Promise<boolean> {
    if (Date.now() >= deadline) {
      logger.warn(`[APPLY] Save not accepted within timeout after ${attempt} attempt(s) — giving up on this question.`)
      return false
    }

    // Free-text reliably advances on Enter; try it first for those.
    if (isFreeText) {
      await this.page.keyboard.press("Enter").catch(() => undefined)
      if (await this.hasAdvanced(prevQuestion)) return true
    }

    // Re-apply the answer before re-clicking Save: a radio that didn't register the first time
    // (so Save stayed disabled and the click no-op'd) gets re-ticked here. Skip on the very first
    // attempt — the answer was just applied by the caller.
    if (attempt > 0 && reapply) await reapply().catch(() => undefined)

    // Wait for Save to become enabled (disabled marker clears), then click it. A slow site can
    // take several seconds to register the answer and clear the disabled marker, so give it a
    // generous, configurable window rather than racing past it and clicking a still-disabled Save.
    const enableTimeout = Number(process.env.CHATBOT_ANSWER_ENABLE_TIMEOUT_MS || 8_000)
    await this.page
      .locator("[class*='chatbot'] .send.disabled")
      .first()
      .waitFor({ state: "hidden", timeout: enableTimeout })
      .catch(() => undefined)
    await this.clickSave()
    if (await this.hasAdvanced(prevQuestion)) return true

    // Last resort for choice questions: Enter.
    if (!isFreeText) {
      await this.page.keyboard.press("Enter").catch(() => undefined)
      if (await this.hasAdvanced(prevQuestion)) return true
    }

    return this.submitRetry(prevQuestion, isFreeText, reapply, deadline, attempt + 1)
  }

  /**
   * True once the chatbot left `prevQuestion` (new question shown, drawer closed, or applied).
   * Polls so that an applied confirmation short-circuits IMMEDIATELY — the moment Naukri confirms
   * the application we stop waiting and let the caller return "applied" so the run moves straight
   * on to the next job. The overall window is configurable (slow sites take longer to advance).
   */
  private async hasAdvanced(prevQuestion: string, timeout = Number(process.env.CHATBOT_ADVANCE_TIMEOUT_MS || 6_000)): Promise<boolean> {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      if (await this.isApplied()) return true
      if (!(await this.chatbotDrawer().first().isVisible().catch(() => false))) return true
      const q = await this.currentQuestion()
      if (q && q !== prevQuestion) return true
      await this.page.waitForTimeout(300)
    }
    return false
  }

  /**
   * Map a free-text chatbot question to an answer using the candidate profile.
   *  - notice period → noticeDays; current/expected CTC → ctc fields.
   *  - ANY "years of experience" question (overall or in a specific skill) → total years (5).
   *  - affirmative questions (interview availability, relocation, …) → "Yes".
   *  - anything else → defaultAnswer ("Yes").
   */
  private answerFor(question: string, profile: ChatbotProfile): string {
    const q = question.toLowerCase()

    // Order matters — most specific first.
    // DOB must come before the year/experience rule below (a date contains a 4-digit year that
    // would otherwise be mistaken for an experience question). Answer in dd/mm/yyyy.
    if (/\bdob\b|date of birth|birth\s*date|d\.?o\.?b\.?|born on|your birthday/.test(q))
      return profile.dateOfBirth ?? "05/04/1994"
    if (/middle\s*name/.test(q)) return profile.middleName ?? "Anil"
    if (/\blwd\b|last working day/.test(q)) return "NA"
    if (/serving\s*(your\s*)?notice|currently serving|are you serving|notice period\?.*serving/.test(q)) return "No"
    if (/expected\s*(ctc|salary|lpa)/.test(q)) return profile.expectedCtc ?? "0"
    if (/current\s*(ctc|salary|lpa)/.test(q) || /\bctc\b/.test(q)) return profile.currentCtc ?? "0"
    if (/notice/.test(q)) return profile.noticeDays ?? "30"
    if (/current\s*(location|city)|present\s*(location|city)|where are you (currently )?(located|based)|location.*currently/.test(q))
      return profile.currentLocation ?? "Vadodara"
    if (/preferred\s*(job\s*)?(location|city|work location)|location preference|preferred to work/.test(q))
      return profile.preferredLocationAnswer ?? "Anywhere in India"
    if (/gap|career break|\bbond\b|backlog|arrears/.test(q)) return "No"
    // Years-of-experience: total years for general/known-skill questions, 0 for a skill we
    // don't list (honest — don't claim years in something not on the profile).
    if (/year|experience|\bexp\b/.test(q)) {
      return String(this.questionSkill(q, profile) === false ? 0 : profile.totalYears)
    }
    // "Mention / list / which tools / frameworks / skills …" → answer with the candidate's skills
    // (a far better free-text answer than a bare "Yes").
    if (/\b(mention|list|name|specify|which|what)\b/.test(q) && /tool|framework|skill|technolog|languag/.test(q)) {
      return profile.skills.slice(0, 8).join(", ")
    }
    if (this.isAffirmative(q)) return "Yes"

    return profile.defaultAnswer ?? "Yes"
  }

  /** Convert a dd/mm/yyyy date string to the yyyy-mm-dd a native <input type="date"> requires. */
  private toIsoDate(ddmmyyyy: string): string {
    const m = ddmmyyyy.match(/^\s*(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})\s*$/)
    if (!m) return ddmmyyyy
    const [, d, mo, y] = m
    return `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`
  }
}