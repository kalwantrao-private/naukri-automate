// Credential + auth-state resolution for Naukri. Modeled on the team-hub-e2e
// `credentials.ts` contract (env-driven profiles, per-account storage-state files)
// but trimmed to Naukri's single-secret username/password login (no SSO/TOTP).
import * as path from "path"
import { loadEnv } from "./env"

loadEnv()

/** A credential profile is keyed by a short, lowercase, filesystem-safe id. */
export type CredentialKey = string

export interface NaukriAccount {
  key: CredentialKey
  username: string
  password: string
}

/**
 * Resolve the directory that holds reusable Playwright storage-state files.
 * Precedence: AUTH_STATE_DIR (explicit) -> ./test-auth-states.
 * Resolved at call time so .env overlays are already applied.
 */
export function resolveAuthStateDir(): string {
  const explicit = process.env.AUTH_STATE_DIR?.trim()
  if (explicit) return path.resolve(process.cwd(), explicit)
  return path.resolve(process.cwd(), "test-auth-states")
}

/** Absolute path to the storage-state file for a given credential key. */
export function resolveAuthStatePath(key: CredentialKey = getPrimaryCredentialKey()): string {
  return path.join(resolveAuthStateDir(), `${key.toLowerCase()}.json`)
}

/**
 * The primary credential key for the run. Override with NAUKRI_ACCOUNT_KEY if you
 * keep multiple profiles; otherwise the stable default "primary" is used.
 */
export function getPrimaryCredentialKey(): CredentialKey {
  return (process.env.NAUKRI_ACCOUNT_KEY?.trim() || "primary").toLowerCase()
}

/**
 * Build the account profile from environment variables.
 * Reads NAUKRI_USERNAME / NAUKRI_PASSWORD (the common case) and also supports
 * keyed overrides NAUKRI__<KEY>__USERNAME / NAUKRI__<KEY>__PASSWORD so several
 * accounts can coexist.
 *
 * @throws when username or password cannot be resolved — the only thing a user can fix.
 */
export function getNaukriAccount(key: CredentialKey = getPrimaryCredentialKey()): NaukriAccount {
  const upper = key.toUpperCase()
  const username = process.env[`NAUKRI__${upper}__USERNAME`]?.trim() || process.env.NAUKRI_USERNAME?.trim()
  const password = process.env[`NAUKRI__${upper}__PASSWORD`] || process.env.NAUKRI_PASSWORD

  if (!username || !password) {
    throw new Error(
      `Missing Naukri credentials for "${key}". Set NAUKRI_USERNAME and NAUKRI_PASSWORD in .env.local ` +
        `(or NAUKRI__${upper}__USERNAME / NAUKRI__${upper}__PASSWORD for a keyed profile).`,
    )
  }

  return { key: key.toLowerCase(), username, password }
}