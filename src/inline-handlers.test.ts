import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * index.html's Content-Security-Policy allows scripts from the page's own origin only, with
 * no 'unsafe-inline'. So an inline event handler (`onclick="..."`) in markup the app writes
 * does nothing, and a window the app opens with `window.open('')` inherits the same policy.
 * The reasoning window's Close button was one: it carried onclick="window.close()" and never
 * closed anything. Handlers have to be attached from a module, with addEventListener.
 *
 * JSX props (`onClick={...}`) are not attributes in markup, so they are not matched.
 */
const INLINE_HANDLER = /<[a-z][^<>]*\son[a-z]+\s*=\s*["']/i

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return /\.(ts|tsx)$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : []
  })
}

describe('markup the app writes has no inline event handlers', () => {
  it('index.html forbids inline script, so this matters', () => {
    const csp = readFileSync(join(process.cwd(), 'index.html'), 'utf8').match(/script-src ([^;"]*)/)
    expect(csp?.[1]).toBeDefined()
    expect(csp?.[1]).not.toMatch(/unsafe-inline/)
  })

  it.each(sources(join(process.cwd(), 'src')).map((path) => [path.slice(process.cwd().length + 1), path]))(
    '%s',
    (_name, path) => {
      const match = readFileSync(path, 'utf8').match(INLINE_HANDLER)
      expect(match?.[0]).toBeUndefined()
    },
  )
})
