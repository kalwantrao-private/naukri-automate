// Loads and validates data/job-preferences.json into a typed object the matcher and
// specs can rely on. Kept dependency-free so it can be imported from config-time code.
import * as fs from "fs"
import * as path from "path"

export interface ExperiencePrefs {
  totalYears: number
  cvOverridesExperience: boolean
  minJobYears: number
  maxJobYears: number
}

export interface MatchingPrefs {
  minSkillOverlap: number
  minTitleScore: number
  titleMustIncludeAny: string[]
  excludeKeywords: string[]
}

export interface RunLimits {
  maxApplicationsPerRun: number
  maxPagesToScan: number
  skipExternalApply: boolean
}

export interface JobPreferences {
  searchKeywords: string[]
  locations: string[]
  skills: string[]
  experience: ExperiencePrefs
  matching: MatchingPrefs
  salary: { minLpa: number }
  limits: RunLimits
}

const DEFAULT_PATH = path.resolve(process.cwd(), "data", "job-preferences.json")

/** Read + parse preferences. Throws a clear error if the file is missing or malformed. */
export function loadJobPreferences(filePath: string = process.env.JOB_PREFS_PATH || DEFAULT_PATH): JobPreferences {
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  if (!fs.existsSync(filePath)) {
    throw new Error(`Job preferences file not found at ${filePath}. Copy/edit data/job-preferences.json.`)
  }
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  const raw = fs.readFileSync(filePath, "utf-8")
  let parsed: JobPreferences
  try {
    parsed = JSON.parse(raw) as JobPreferences
  } catch (error) {
    throw new Error(`Could not parse ${filePath} as JSON: ${(error as Error).message}`)
  }

  if (!Array.isArray(parsed.searchKeywords) || parsed.searchKeywords.length === 0) {
    throw new Error(`job-preferences.json must define a non-empty "searchKeywords" array.`)
  }
  return parsed
}