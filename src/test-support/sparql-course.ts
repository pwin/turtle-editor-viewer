/**
 * Where the SPARQL_Course checkout is, for the suites that run its material.
 *
 * `SPARQL_COURSE` when it is set, otherwise a sibling of this repository, which is how the
 * two are checked out side by side. It used to be a fixed `C:/repos/SPARQL_Course`; with the
 * course anywhere else, every course-driven suite skipped itself and the run still read as
 * green. They still skip when the course is absent, so CI elsewhere does not fail on a
 * missing sibling checkout, but they now say so and say where they looked.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export const COURSE = process.env.SPARQL_COURSE ?? join(process.cwd(), '..', 'SPARQL_Course')

/** True when `files` (relative to the course) all exist; warns, naming them, when not. */
export function courseHas(...files: string[]): boolean {
  const missing = files.filter((f) => !existsSync(join(COURSE, f)))
  if (missing.length > 0) {
    console.warn(
      `SPARQL_Course suite skipped: ${missing.join(', ')} not found under ${COURSE}. ` +
        'Set SPARQL_COURSE to the course checkout to run it.',
    )
  }
  return missing.length === 0
}
