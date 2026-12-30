/**
 * The engine stays inside the browser tab: no network, no telemetry.
 *
 * `semops-wasm` comes from SemOps System, which also builds a server that exports
 * OpenTelemetry over OTLP/HTTP. That export lives in `holos-server` and nothing in the
 * WebAssembly build depends on it -- but "nothing depends on it" is a fact about one release
 * of someone else's dependency graph, so this file checks it again on every upgrade rather
 * than trusting it.
 *
 * A WebAssembly module can do nothing the page does not hand it: its import list is the
 * whole of its reach. So the checks are, in order of strength:
 *
 * 1. every import comes from the package's own glue, and is one of a reviewed set;
 * 2. the glue behind those imports names no network or telemetry API;
 * 3. the binary carries none of the server's HTTP or telemetry crates;
 * 4. the engine, asked to reach out every way a query or a shapes graph can, does not.
 *
 * A failure here is not necessarily a vulnerability. It means the engine can now do
 * something it could not before, and someone has to read what before the upgrade ships.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as semops from 'semops-wasm-node'

const pkg = (name: string, file: string) => join(process.cwd(), 'node_modules', name, file)
const BROWSER_WASM = pkg('semops-wasm', 'semops_wasm_bg.wasm')
const BROWSER_GLUE = pkg('semops-wasm', 'semops_wasm_bg.js')
const NODE_WASM = pkg('semops-wasm-node', 'semops_wasm_bg.wasm')

/**
 * What the module may ask the page for, by the name wasm-bindgen gives it with the hash
 * taken off. Reviewed against semops-wasm 0.31.0's glue:
 *
 * - `Error`, `String`, `new`, `push`, `set`, `stack`: building errors, strings, objects
 *   and arrays to return results in, and reading a stack for a panic message.
 * - `error`: `console.error`, for a panic.
 * - `getRandomValues`: `crypto.getRandomValues`, for blank node ids and `UUID()`.
 * - `now`: `Date.now`, for SPARQL's `NOW()`.
 * - `__wbindgen_throw`, `__wbindgen_init_externref_table`, `__wbindgen_generic`:
 *   wasm-bindgen's own plumbing.
 *
 * Added in 0.34.0, whose graph API (`parse`, `serialize`, `Store.add`/`addAll`/`match`)
 * takes rdf-js terms and quads from the page, so the module now reads JavaScript values
 * it is handed. Reviewed against 0.34.0's glue, every one a one-line read or test:
 *
 * - `iterator`, `next`, `done`, `value`, `call`: the iterator protocol over an iterable it
 *   was given (`Symbol.iterator`, then `next.call(it)`). `call` passes a receiver and no
 *   arguments.
 * - `get`, `get_unchecked`, `length`, `from`, `entries`: reading what it was given --
 *   `Reflect.get(value, key)`, `value[i]`, `Array.from`, `Object.entries`.
 * - `instanceof_ArrayBuffer`, `instanceof_Uint8Array`, `prototypesetcall`: telling bytes
 *   from other values, and copying them into its memory (`Uint8Array.prototype.set`).
 * - `__wbindgen_number_get`, `__wbindgen_string_get`, `__wbindgen_boolean_get`,
 *   `__wbindgen_is_null`, `__wbindgen_is_object`, `__wbindgen_is_function`,
 *   `__wbindgen_is_undefined`, `__wbindgen_jsval_loose_eq`, `__wbindgen_debug_string`:
 *   wasm-bindgen's type tests and conversions on those values.
 *
 * So the module can now read the objects it is passed and what hangs off them, and call a
 * method on one with no arguments. That reaches no further than what the page hands it:
 * none of these names a global, and the glue test below still finds no network API.
 *
 * Added in 0.34.1, whose graph API and `query` hand quads and rows across as one JSON text
 * per call instead of one property at a time (SemopsSystem #97). Reviewed against 0.34.1's
 * glue:
 *
 * - `parse`: `JSON.parse(getStringFromWasm0(ptr, len))`, building the objects it returns
 *   from a string it wrote.
 * - `stringify`: `JSON.stringify(value)` on the quads it was given, to read them in one
 *   crossing. JSON.stringify calls a value's own `toJSON`, which is the page's code run on
 *   the page's own objects, as reading a getter already was.
 *
 * Both are JSON functions on values already in hand, and touch nothing outside them.
 *
 * Added in 0.36.0, reviewed against its glue:
 *
 * - `__wbindgen_is_string`: `typeof value === 'string'`, one more of wasm-bindgen's type
 *   tests on a value the page passed, beside `is_null`, `is_object` and the rest.
 */
const REVIEWED_IMPORTS = new Set([
  'Error',
  'String',
  'new',
  'push',
  'set',
  'stack',
  'error',
  'getRandomValues',
  'now',
  '__wbindgen_throw',
  '__wbindgen_init_externref_table',
  '__wbindgen_generic',
  // 0.34.0: reading the rdf-js values the graph API is given.
  'iterator',
  'next',
  'done',
  'value',
  'call',
  'get',
  'get_unchecked',
  'length',
  'from',
  'entries',
  'instanceof_ArrayBuffer',
  'instanceof_Uint8Array',
  'prototypesetcall',
  '__wbindgen_number_get',
  '__wbindgen_string_get',
  '__wbindgen_boolean_get',
  '__wbindgen_is_null',
  '__wbindgen_is_object',
  '__wbindgen_is_function',
  '__wbindgen_is_undefined',
  '__wbindgen_jsval_loose_eq',
  '__wbindgen_debug_string',
  // 0.34.1: quads and rows cross as one JSON text.
  'parse',
  'stringify',
  // 0.36.0: a type test.
  '__wbindgen_is_string',
  // 0.38.0: how `serde_wasm_bindgen` reads an options object (`diff`, `repair`,
  // `prefixAlignment`): `key in object`, `object[key]` and `Array.isArray`. Each is one
  // line of glue with no side effect.
  '__wbindgen_in',
  'get_with_ref_key',
  'isArray',
])

/** `__wbg_now_aa4ccb83129e9e55` to `now`; `__wbindgen_generic_0000000000000001` to `__wbindgen_generic`. */
const importKind = (name: string) => name.replace(/^__wbg_/, '').replace(/_[0-9a-f]{16}$/, '')

/**
 * Every way a script in a page can send something somewhere: requests, sockets, beacons,
 * workers that could do either, and the DOM (an `<img>` with a crafted `src` is a request).
 */
const NETWORK_APIS =
  /\b(fetch|XMLHttpRequest|WebSocket|WebTransport|EventSource|sendBeacon|RTCPeerConnection|importScripts|navigator|Worker|SharedWorker|serviceWorker|document|location|Image|open|postMessage|BroadcastChannel)\b|\bimport\s*\(|\brequire\s*\(/

/** What SemOps System's server links for telemetry and HTTP, and must never reach the browser. */
const SERVER_ONLY = ['opentelemetry', 'otlp', 'otel_exporter', 'x-protobuf', 'reqwest', 'ureq', 'tiny_http', 'hyper', 'object_store', 'azure']

/** The glue's code with its doc comments gone: those mention `fetch` in an example. */
const code = (js: string) => js.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

describe('semops-wasm stays in the browser tab', () => {
  it('ships the same binary to the browser as the Node package the tests run', () => {
    // So every engine test in this suite exercises the bytes the browser loads.
    const digest = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex')
    expect(digest(NODE_WASM)).toBe(digest(BROWSER_WASM))
  })

  it('imports only from its own glue, and only what has been reviewed', () => {
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(readFileSync(BROWSER_WASM)))
    expect(imports.length).toBeGreaterThan(0)
    // A module of its own (an inline-JS snippet, say) would be code this file has not read.
    expect([...new Set(imports.map((i) => i.module))]).toEqual(['./semops_wasm_bg.js'])
    const unreviewed = [...new Set(imports.map((i) => importKind(i.name)))].filter((k) => !REVIEWED_IMPORTS.has(k))
    expect(unreviewed, 'new capabilities the engine asks the page for; read their glue before upgrading').toEqual([])
    expect(existsSync(pkg('semops-wasm', 'snippets'))).toBe(false)
  })

  it('has glue that names no network API', () => {
    const glue = code(readFileSync(BROWSER_GLUE, 'utf8'))
    expect(glue).toContain('globalThis.crypto.getRandomValues')
    expect(glue.match(NETWORK_APIS)?.[0]).toBeUndefined()
  })

  it('carries none of the server telemetry or HTTP crates', () => {
    const binary = readFileSync(BROWSER_WASM).toString('latin1').toLowerCase()
    expect(SERVER_ONLY.filter((name) => binary.includes(name))).toEqual([])
  })

  it('runs no install-time scripts', () => {
    for (const name of ['semops-wasm', 'semops-wasm-node']) {
      const manifest = JSON.parse(readFileSync(pkg(name, 'package.json'), 'utf8')) as { scripts?: object }
      expect(manifest.scripts ?? {}, name).toEqual({})
    }
  })
})

describe('semops-wasm does not reach out when asked to', () => {
  const ELSEWHERE = 'https://elsewhere.example/sparql'
  const DATA = '@prefix ex: <http://ex/> . ex:a a ex:T ; ex:p 1 .'
  const fetchSpy = vi.fn(() => Promise.reject(new Error('the engine called fetch')))

  afterEach(() => {
    vi.unstubAllGlobals()
    fetchSpy.mockClear()
  })

  const store = () => {
    vi.stubGlobal('fetch', fetchSpy)
    const s = new semops.Store()
    s.loadTurtle(DATA)
    return s
  }

  it('refuses SERVICE in an ordinary query', () => {
    const s = store()
    try {
      expect(() => s.query(`SELECT * WHERE { SERVICE <${ELSEWHERE}> { ?s ?p ?o } }`)).toThrow(/not supported/)
    } finally {
      s.free()
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('hands a federated query back to the host rather than fetching it', () => {
    const s = store()
    try {
      const { pending } = s.queryFederated(`SELECT * WHERE { SERVICE <${ELSEWHERE}> { ?s ?p ?o } }`) as {
        pending: { endpoint: string }[]
      }
      // federation.ts decides whether to call it, against its allow-list.
      expect(pending.map((p) => p.endpoint)).toEqual([ELSEWHERE])
    } finally {
      s.free()
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('refuses LOAD of a remote document', () => {
    const s = store()
    try {
      expect(() => s.update('LOAD <https://elsewhere.example/data.ttl>')).toThrow(/remote fetch is not enabled/)
    } finally {
      s.free()
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  // A shapes graph is content someone else may have written, and under the rules modes it is
  // a program the engine runs. Each place it can carry a query is checked.
  const SHAPES = `@prefix sh: <http://www.w3.org/ns/shacl#> . @prefix ex: <http://ex/> .\n`
  const REMOTE = `SERVICE <${ELSEWHERE}> { $this ?p ?o }`

  it.each([
    ['a constraint', `ex:S a sh:NodeShape ; sh:targetClass ex:T ;
       sh:sparql [ sh:select "SELECT $this WHERE { ${REMOTE} }" ] .`, 'none'],
    ['a SPARQL target', `ex:S a sh:NodeShape ;
       sh:target [ a sh:SPARQLTarget ; sh:select "SELECT ?this WHERE { ${REMOTE.replace(/\$this/g, '?this')} }" ] ;
       sh:property [ sh:path ex:p ; sh:minCount 1 ] .`, 'none'],
    ['a rule, run once', `ex:S a sh:NodeShape ; sh:targetClass ex:T ;
       sh:rule [ a sh:SPARQLRule ; sh:construct "CONSTRUCT { $this <http://ex/q> ?o } WHERE { ${REMOTE} }" ] .`, 'rules'],
    ['a rule, iterated', `ex:S a sh:NodeShape ; sh:targetClass ex:T ;
       sh:rule [ a sh:SPARQLRule ; sh:construct "CONSTRUCT { $this <http://ex/q> ?o } WHERE { ${REMOTE} }" ] .`, 'rules-iterated'],
  ])('refuses SERVICE in %s of a shapes graph', (_where, shapes, inference) => {
    vi.stubGlobal('fetch', fetchSpy)
    expect(() => semops.Validator.fromTurtle(SHAPES + shapes).validateTurtle(DATA, undefined, inference)).toThrow(
      /SERVICE cannot be combined/,
    )
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
