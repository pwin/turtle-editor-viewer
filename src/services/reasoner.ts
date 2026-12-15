import type { Inconsistency } from 'semops-wasm'
import type { RDFQuad } from '@/types'
import { loadSemopsEngine } from './semops-engine'

/**
 * OWL 2 RL reasoning over the open document, in SemOps System.
 *
 * `Store.entail('owl-rl')` computes the closure under the OWL 2 RL/RDF rules, RDFS
 * included, into a graph of its own, so what was asserted and what was inferred never mix
 * and the inferred triples are simply that graph's contents. It replaces hylar-core, the
 * one reasoner this editor carried beside the engine: a second implementation of the
 * rules, with its own copy of every term, which turned literals into strings and lost
 * RDF 1.2 text direction on the way back. The engine keeps the terms it was given.
 *
 * It also reports contradictions, which hylar did not: an individual in two disjoint
 * classes, `owl:sameAs` and `owl:differentFrom` together, a maximum cardinality broken,
 * and the rest of the rules OWL 2 RL writes with `false` as their conclusion. The closure
 * is written even when there are some, so both are shown.
 */

export interface ReasoningResult {
  explicitTriples: string[]
  implicitTriples: string[]
  /**
   * Each contradiction the OWL 2 RL rules found: the rule, as the profile names it (`cax-dw`,
   * `eq-diff1`, ...), a message, and the terms involved. The engine's own type.
   */
  inconsistencies: Inconsistency[]
  /** How many there were: the engine lists the first thousand. */
  inconsistencyCount: number
  error?: string
}

const empty = (error: string): ReasoningResult => ({
  explicitTriples: [],
  implicitTriples: [],
  inconsistencies: [],
  inconsistencyCount: 0,
  error,
})

/** N-Quads text as one string per line: N-Triples for a quad in the default graph. */
const lines = (text: string) => text.split('\n').filter((line) => line.trim() !== '')

/**
 * The document's quads and their OWL 2 RL closure, as N-Triples lines.
 *
 * The explicit triples are written as N-Quads, which is N-Triples for the default graph and
 * keeps a graph name where JSON-LD input had one. The inferred ones come out of the
 * engine's own graph and are listed as plain triples, without its name.
 */
export async function performReasoning(quads: RDFQuad[]): Promise<ReasoningResult> {
  let store: InstanceType<Awaited<ReturnType<typeof loadSemopsEngine>>['Store']> | undefined
  try {
    const { Store, serialize } = await loadSemopsEngine()
    store = new Store()
    store.addAll(quads)
    const report = store.entail('owl-rl', undefined, undefined)

    const inferred = (store.match(undefined, undefined, undefined, {
      termType: 'NamedNode',
      value: report.graph,
    }) as RDFQuad[]).map((q) => ({
      termType: 'Quad' as const,
      subject: q.subject,
      predicate: q.predicate,
      object: q.object,
      graph: { termType: 'DefaultGraph' as const, value: '' },
    }))

    return {
      explicitTriples: lines(serialize(quads, 'nquads', {})),
      implicitTriples: lines(serialize(inferred as RDFQuad[], 'nquads', {})),
      inconsistencies: report.inconsistencies,
      inconsistencyCount: report.inconsistencyCount,
    }
  } catch (error) {
    return empty(`Reasoning error: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    // WASM memory never shrinks, so a store is freed as soon as it has answered.
    store?.free()
  }
}

/**
 * Open a new window to display reasoning results
 */
export function displayReasoningResults(result: ReasoningResult): void {
  const windowFeatures = 'width=1020,height=800,resizable=yes,scrollbars=yes'
  const resultWindow = window.open('', 'reasoning-results', windowFeatures)

  if (!resultWindow) {
    alert('Could not open results window. Please allow popups for this site.')
    return
  }

  resultWindow.document.write(`
    <!DOCTYPE html>
    <html>
      <head>
        <title>OWL 2 RL Reasoning Results</title>
        <style>
          body {
            font-family: Arial, sans-serif;
            margin: 20px;
            background-color: #f5f5f5;
          }
          h2 {
            color: #333;
            border-bottom: 2px solid #007acc;
            padding-bottom: 5px;
          }
          textarea {
            width: 100%;
            height: 300px;
            font-family: 'Courier New', monospace;
            font-size: 12px;
            border: 1px solid #ccc;
            border-radius: 4px;
            padding: 10px;
            background-color: white;
          }
          .error, .inconsistent {
            color: #d32f2f;
            background-color: #ffebee;
            padding: 10px;
            border-radius: 4px;
            border: 1px solid #d32f2f;
            margin-bottom: 20px;
          }
          .inconsistent textarea { height: 120px; color: inherit; }
          .stats {
            background-color: #e3f2fd;
            padding: 10px;
            border-radius: 4px;
            border: 1px solid #1976d2;
            margin-bottom: 20px;
          }
        </style>
      </head>
      <body>
        <h1>OWL 2 RL Reasoning Results</h1>

        <div class="error" id="error" hidden><strong>Error:</strong> <span id="error-text"></span></div>

        <div class="inconsistent" id="inconsistent" hidden>
          <strong>The data is inconsistent:</strong> <span id="inconsistency-count"></span>
          contradiction(s) under OWL 2 RL. The inferred triples below are still the full closure.
          <textarea readonly id="inconsistencies"></textarea>
        </div>

        <div class="stats">
          <strong>Statistics:</strong><br>
          Explicit Triples: <span id="explicit-count"></span><br>
          Implicit (Inferred) Triples: <span id="implicit-count"></span><br>
          Total: <span id="total-count"></span>
        </div>

        <h2>Explicit Triples</h2>
        <textarea readonly id="explicit"></textarea>

        <h2>Implicit (Inferred) Triples</h2>
        <textarea readonly id="implicit"></textarea>

        <br><br>
        <button id="close-window">Close Window</button>
      </body>
    </html>
  `)

  resultWindow.document.close()

  // The shell above is fixed markup. Everything that comes from the data
  // (triples, and messages that may quote it) is set as text, never
  // written as HTML: a literal containing "</textarea><img onerror=...>"
  // would otherwise run in this window, which shares the app's origin.
  const doc = resultWindow.document
  // The window starts as about:blank, so it inherits this page's Content-Security-Policy,
  // which allows no inline script: an onclick attribute here is blocked, and the button did
  // nothing. The handler is attached from this module instead, which the policy allows.
  doc.getElementById('close-window')?.addEventListener('click', () => resultWindow.close())
  const setText = (id: string, text: string) => {
    const el = doc.getElementById(id)
    if (el) el.textContent = text
  }
  if (result.error) {
    setText('error-text', result.error)
    doc.getElementById('error')?.removeAttribute('hidden')
  }
  if (result.inconsistencyCount > 0) {
    setText('inconsistency-count', String(result.inconsistencyCount))
    setText('inconsistencies', result.inconsistencies.map((i) => `${i.rule}: ${i.message}`).join('\n'))
    doc.getElementById('inconsistent')?.removeAttribute('hidden')
  }
  setText('explicit-count', String(result.explicitTriples.length))
  setText('implicit-count', String(result.implicitTriples.length))
  setText('total-count', String(result.explicitTriples.length + result.implicitTriples.length))
  setText('explicit', result.explicitTriples.join('\n'))
  setText('implicit', result.implicitTriples.join('\n'))
}
