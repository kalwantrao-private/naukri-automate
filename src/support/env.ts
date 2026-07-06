// Loads .env layers once, before any credential / config code reads process.env.
// Precedence (later wins): .env  ->  .env.local. A real shell value always wins
// over both, matching the team-hub-e2e convention.
import * as fs from "fs"
import * as path from "path"
import dotenv from "dotenv"

let loaded = false

/** Idempotently overlay .env then .env.local onto process.env without clobbering real shell values. */
export function loadEnv(cwd: string = process.cwd()): void {
  if (loaded) return
  loaded = true

  for (const file of [".env", ".env.local"]) {
    const full = path.resolve(cwd, file)
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    if (fs.existsSync(full)) {
      // override:false -> existing (shell-provided) values take precedence.
      dotenv.config({ path: full, override: false })
    }
  }
}