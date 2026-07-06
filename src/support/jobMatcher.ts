// Pure, side-effect-free scoring of a scraped job listing against the candidate's
// resolved profile (CV-derived skills/years merged with job-preferences.json). Kept
// pure so it is trivially unit-testable and reusable from both the spec and any future
// MCP-driven exploration script.
import type { JobPreferences } from "./jobPreferences"

/** A job as scraped from a Naukri search/result tile. All fields best-effort. */
export interface ScrapedJob {
  title: string
  company?: string
  location?: string
  /** Raw experience text from the tile, e.g. "3-6 Yrs". */
  experienceText?: string
  /** Skill/tag chips shown on the tile. */
  tags?: string[]
  /** Any longer description/snippet text available. */
  description?: string
  /** Stable id or apply URL for de-duplication. */
  id?: string
}

/** The candidate profile the matcher scores against. */
export interface CandidateProfile {
  skills: string[]
  totalYears?: number
}

export interface MatchResult {
  apply: boolean
  score: number
  matchedSkills: string[]
  reasons: string[]
}

/** Parse "3-6 Yrs" / "5+ years" / "2 to 4 yrs" into a [min,max] range (years). */
export function parseExperienceRange(text?: string): { min?: number; max?: number } {
  if (!text) return {}
  const nums = [...text.matchAll(/(\d{1,2}(?:\.\d)?)/g)].map((m) => Number(m[0])).filter((n) => Number.isFinite(n))
  if (nums.length === 0) return {}
  if (nums.length === 1) {
    // "5+ Yrs" -> min only; "5 Yrs" -> treat as min.
    return { min: nums[0], max: /\+/.test(text) ? undefined : nums[0] }
  }
  return { min: Math.min(nums[0], nums[1]), max: Math.max(nums[0], nums[1]) }
}

const norm = (s: string) => s.toLowerCase().trim()

/** Skills (case-insensitive) shared between the candidate and the job's tags/title/description. */
export function skillOverlap(job: ScrapedJob, candidate: CandidateProfile): string[] {
  const haystack = norm([job.title, job.description, ...(job.tags ?? [])].filter(Boolean).join(" | "))
  return candidate.skills.filter((skill) => haystack.includes(norm(skill)))
}

/**
 * Decide whether to apply to a job and why. Pure function — returns a structured
 * verdict the caller can log/act on. The rules:
 *  - Title must contain at least one allowed keyword (titleMustIncludeAny) and none excluded.
 *  - Skill overlap must meet minSkillOverlap.
 *  - Candidate's years must fall within the job's stated range (with prefs min/max clamps).
 */
export function evaluateJob(
  job: ScrapedJob,
  candidate: CandidateProfile,
  prefs: JobPreferences,
): MatchResult {
  const reasons: string[] = []
  const title = norm(job.title)
  const blob = norm([job.title, job.description, ...(job.tags ?? [])].filter(Boolean).join(" "))

  // 1. Exclusions are hard stops.
  const hitExclusion = prefs.matching.excludeKeywords.find((kw) => blob.includes(norm(kw)))
  if (hitExclusion) {
    return { apply: false, score: 0, matchedSkills: [], reasons: [`excluded by keyword "${hitExclusion}"`] }
  }

  // 2. Title relevance.
  const titleHits = prefs.matching.titleMustIncludeAny.filter((kw) => title.includes(norm(kw)))
  if (titleHits.length < prefs.matching.minTitleScore) {
    reasons.push(`title "${job.title}" lacks required keywords (${prefs.matching.titleMustIncludeAny.join(", ")})`)
  }

  // 3. Skill overlap.
  const matchedSkills = skillOverlap(job, candidate)
  if (matchedSkills.length < prefs.matching.minSkillOverlap) {
    reasons.push(`only ${matchedSkills.length} skill(s) overlap; need ${prefs.matching.minSkillOverlap}`)
  }

  // 4. Experience fit. Candidate years must be >= job min and <= job max (when stated),
  //    and the job's band must intersect the user's allowed [minJobYears, maxJobYears].
  const years = candidate.totalYears
  const range = parseExperienceRange(job.experienceText)
  if (years !== undefined) {
    if (range.min !== undefined && years < range.min) {
      reasons.push(`needs ${range.min}+ yrs but candidate has ${years}`)
    }
    if (range.max !== undefined && years > range.max) {
      reasons.push(`max ${range.max} yrs but candidate has ${years}`)
    }
  }
  if (range.max !== undefined && range.max < prefs.experience.minJobYears) {
    reasons.push(`job band tops out below preferred min (${prefs.experience.minJobYears} yrs)`)
  }
  if (range.min !== undefined && range.min > prefs.experience.maxJobYears) {
    reasons.push(`job band starts above preferred max (${prefs.experience.maxJobYears} yrs)`)
  }

  const apply = reasons.length === 0
  const score = (apply ? 10 : 0) + titleHits.length + matchedSkills.length
  if (apply) reasons.push(`matched ${matchedSkills.length} skills, title hits: ${titleHits.join(", ") || "n/a"}`)

  return { apply, score, matchedSkills, reasons }
}