// Extracts a candidate profile (skills + total years of experience) from the CV the
// user drops into ./cv. Supports plain-text .txt/.md out of the box, and .pdf when the
// optional `pdf-parse` package is installed (loaded lazily; if it's absent the parser
// warns and degrades instead of failing the run). .docx is detected and reported with a
// friendly hint to export as PDF/TXT.
//
// The extraction is intentionally heuristic: it augments the explicit
// data/job-preferences.json, it does not replace human review.
import * as fs from "fs"
import * as path from "path"
import { logger } from "./logger"
import type { JobPreferences } from "./jobPreferences"

export interface CvProfile {
  /** Absolute path of the CV that was parsed, if any. */
  sourcePath?: string
  /** Raw extracted text (lowercased copy is used for matching). */
  rawText: string
  /** Skills detected from the preferences skill list that appear in the CV. */
  skills: string[]
  /** Best-effort total years of professional experience parsed from the CV. */
  totalYears?: number
}

const CV_DIR = path.resolve(process.cwd(), "cv")
const SUPPORTED = [".pdf", ".txt", ".md"]

/** Find the most recently modified CV file in ./cv, or undefined if none. */
export function findCvFile(dir: string = CV_DIR): string | undefined {
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  if (!fs.existsSync(dir)) return undefined
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  const files = fs
    .readdirSync(dir)
    .filter((f) => !f.startsWith("."))
    .map((f) => path.join(dir, f))
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    .filter((f) => fs.statSync(f).isFile())

  if (files.length === 0) return undefined

  // Prefer supported types; warn about .docx so the user knows to convert it.
  const docx = files.find((f) => f.toLowerCase().endsWith(".docx"))
  const supported = files
    .filter((f) => SUPPORTED.includes(path.extname(f).toLowerCase()))
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)

  if (supported.length === 0 && docx) {
    logger.warn(`[CV] Found ${path.basename(docx)} but .docx is not parsed. Export it as PDF or TXT into ./cv.`)
    return undefined
  }
  return supported[0]
}

/** Read text out of a CV file (PDF or text). Returns "" if it cannot be read. */
async function extractText(filePath: string): Promise<string> {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === ".txt" || ext === ".md") {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    return fs.readFileSync(filePath, "utf-8")
  }
  if (ext === ".pdf") {
    try {
      // Lazy + non-literal specifier: pdf-parse is an OPTIONAL dependency. The variable
      // specifier stops TypeScript from statically requiring it to be installed, so the
      // framework type-checks and runs (for TXT/MD) even when pdf-parse is absent.
      const moduleName = "pdf-parse"
      const mod = (await import(moduleName)) as { default: (b: Buffer) => Promise<{ text: string }> }
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      const buffer = fs.readFileSync(filePath)
      const result = await mod.default(buffer)
      return result.text ?? ""
    } catch (error) {
      logger.warn(
        `[CV] Could not parse PDF ${path.basename(filePath)} ` +
          `(install the optional "pdf-parse" package for PDF support, or use TXT/MD): ${(error as Error).message}`,
      )
      return ""
    }
  }
  return ""
}

/**
 * Parse the largest "N years" figure out of CV text. Handles "5 years", "5+ years",
 * "5.5 yrs", "over 6 years of experience". Returns undefined when nothing is found.
 */
export function parseYearsOfExperience(text: string): number | undefined {
  const matches = [...text.matchAll(/(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years?|yrs?)/gi)]
  const years = matches.map((m) => Number(m[1])).filter((n) => Number.isFinite(n) && n > 0 && n < 60)
  if (years.length === 0) return undefined
  return Math.max(...years)
}

/**
 * Build a CvProfile. Detects which of the preference skills appear in the CV text and
 * the best-effort total years of experience.
 */
export async function parseCv(prefs: JobPreferences): Promise<CvProfile> {
  const file = findCvFile()
  if (!file) {
    logger.warn("[CV] No CV found in ./cv — relying on data/job-preferences.json only.")
    return { rawText: "", skills: [...prefs.skills] }
  }

  const rawText = await extractText(file)
  const lower = rawText.toLowerCase()
  const skills = prefs.skills.filter((s) => lower.includes(s.toLowerCase()))
  const totalYears = parseYearsOfExperience(rawText)

  logger.info(
    `[CV] Parsed ${path.basename(file)} — matched ${skills.length}/${prefs.skills.length} skills` +
      (totalYears ? `, ~${totalYears} yrs experience.` : ", experience not detected."),
  )

  return { sourcePath: file, rawText, skills, totalYears }
}