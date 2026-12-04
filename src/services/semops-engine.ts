import * as glue from 'semops-wasm/semops_wasm_bg.js'
import wasmUrl from 'semops-wasm/semops_wasm_bg.wasm?url'
import type { RDFQuad } from '@/types'
import { fetchWasm } from './wasm-asset'

/**
 * Loads the engine: `semops-wasm`, the WebAssembly build of SemOps System at
 * https://github.com/pwin/SemopsSystem. One module holds the RDF parsers and serialisers
 * (`parse`, `serialize`), the HOLOS store and SPARQL 1.2 engine (`Store`) and the SHACL
 * engine (`Validator`), sharing one copy of the RDF model, parsers and SPARQL evaluator,
 * where `holos-wasm` and `shacl-wasm` carried two.
 *
 * One module means one instantiation. The glue keeps the instance in module state, set by
 * `__wbg_set_wasm`, so the SPARQL panel and the SHACL panel must share it: a second
 * instantiation would swap the memory out from under every `Store` and `Validator` the
 * first one made.
 *
 * Instantiated by hand rather than through the package's entry module, which does
 * `import * as wasm from "./semops_wasm_bg.wasm"`, the ESM-integration proposal for Wasm.
 * Vite has no native support for it and fails the build outright. The binary imports a
 * single module, `./semops_wasm_bg.js`, and every function it wants is exported by the
 * glue, so the glue serves as the import object.
 *
 * # Contained in the browser
 *
 * By construction, not by setting. The .wasm is a Vite asset served from the app's own
 * origin (the `?url` import), fetched once on first use, never from a CDN. The module has no
 * HTTP client and no telemetry: what it can ask the page for is its import list -- the clock,
 * `crypto.getRandomValues`, `console.error` for a panic, and object, array and error
 * constructors -- and `semops-engine.containment.test.ts` fails if that list or the glue
 * behind it ever grows a network API. SemOps System's OpenTelemetry export belongs to its
 * server (`holos-server`), which no WebAssembly crate depends on.
 *
 * So a query cannot reach anywhere from inside this module, which is why `SERVICE` is
 * fetched by the host -- see `federation.ts`, where the decision about what may be called is
 * readable. The SHACL engine rejects `SERVICE` inside `sh:sparql` constraints, targets and
 * rules, so a shapes file cannot cause a request either.
 *
 * # The only RDF code in the editor
 *
 * Parsing and writing every syntax (`parse`, `serialize`), querying (`Store`), OWL 2 RL
 * reasoning (`Store.entail`) and SHACL validation (`Validator`) all run in this one module.
 * It took the place of Comunica for SPARQL, and later of n3, rdfxml-streaming-parser, the
 * @rdfjs JSON-LD parser and serialiser, and hylar-core, with the Node polyfills those
 * needed. `scripts/course-corpus.mjs` runs the SPARQL course through it; see
 * `useSparqlEngine.tsx` for what that covers.
 */

/** A syntax error from `parse`, with zero-based lines and columns. */
export interface SemopsParseError {
  message: string
  line: number
  column: number
  endLine: number
  endColumn: number
}

/** What `parse` returns: every quad that parsed, the prefixes in document order, the errors. */
export interface SemopsParseResult {
  quads: RDFQuad[]
  prefixes: Record<string, string>
  errors: SemopsParseError[]
}

export interface SemopsEngine {
  Store: typeof glue.Store
  Validator: typeof glue.Validator
  /** Parse a document into rdf-js quads, keeping going past errors where the format allows. */
  parse: (text: string, format: string, base?: string) => SemopsParseResult
  /** Write rdf-js quads in `format`, with `prefixes` where the format has them. */
  serialize: (quads: RDFQuad[], format: string, prefixes: Record<string, string>) => string
}

/** Where the bytes come from; tests run outside a browser and read the file. */
export type WasmSource = () => Promise<BufferSource>

let source: WasmSource = () => fetchWasm(wasmUrl, 'The SPARQL and SHACL engine')

let engine: Promise<SemopsEngine> | undefined

export function setSemopsWasmSource(fn: WasmSource): void {
  source = fn
  engine = undefined
}

export function loadSemopsEngine(): Promise<SemopsEngine> {
  engine ??= (async (): Promise<SemopsEngine> => {
    const bytes = await source()
    const { instance } = await WebAssembly.instantiate(bytes, { './semops_wasm_bg.js': glue })
    glue.__wbg_set_wasm(instance.exports)
    const start = instance.exports.__wbindgen_start
    if (typeof start === 'function') start()
    return {
      Store: glue.Store,
      Validator: glue.Validator,
      parse: (text, format, base) => glue.parse(text, format, base) as SemopsParseResult,
      serialize: (quads, format, prefixes) => glue.serialize(quads, format, prefixes),
    }
  })().catch((error: unknown) => {
    // Leave the next call free to retry rather than caching the failure.
    engine = undefined
    throw error
  })
  return engine
}
