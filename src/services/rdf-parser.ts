import type { RDFQuad, RDFTerm } from '@/types'
import { extractLabels } from '@/utils/label-utils'
import { loadSemopsEngine, type SemopsParseError } from './semops-engine'

export interface RDFParseResult {
  quads: RDFQuad[]
  prefixes: Record<string, string>
  subjects: string[]
  /** The first syntax error, as a sentence, when there was any. */
  error?: string
  /** Every syntax error, with zero-based lines and columns, as editors count them. */
  errors?: SemopsParseError[]
  labels?: Record<string, string>
}

/**
 * The base every relative IRI is resolved against, whatever the syntax.
 *
 * A document that uses relative IRIs has to get an absolute one from
 * somewhere, and an editor pane has no address to offer. Resolving them all
 * against one placeholder keeps the same document meaning the same thing in
 * Turtle and in JSON-LD, and keeps relative IRIs out of the quads: the SPARQL
 * and SHACL engines refuse an entire graph that contains one, so a single
 * relative term would otherwise cost every query rather than one statement.
 */
export const BASE_IRI = 'http://example.org/'

/** The editor's languages, as SemOps System names the syntaxes. */
const SYNTAX: Record<string, string> = {
  // TriG rather than Turtle: every Turtle document is TriG, and a pasted TriG
  // file then keeps its named graphs, as the parser before this one allowed.
  turtle: 'trig',
  xml: 'rdfxml',
  javascript: 'jsonld',
}

/**
 * Reads RDF in the editor's languages, with SemOps System's parser.
 *
 * One parser for every syntax, in the same engine that queries and validates
 * the result, where this used to take n3 for Turtle, rdfxml-streaming-parser
 * for RDF/XML and @rdfjs/parser-jsonld for JSON-LD, with the Node stream and
 * Buffer polyfills the last two needed.
 *
 * The engine has no HTTP client, so a JSON-LD document whose @context is a URL
 * cannot make it fetch one: the context is refused, and the message says to
 * paste it into the document.
 */
export class RDFParser {
  private prefixes: Record<string, string> = {}

  /**
   * Parse RDF content and detect format automatically
   */
  async parseRDF(content: string, language?: string, sortSubjects: boolean = false): Promise<RDFParseResult> {
    try {
      this.prefixes = {}
      const detected = language || this.detectFormat(content.trim())
      if (detected === 'dot') return this.parseDOT()
      return await this.parse(content, SYNTAX[detected] ?? 'trig', sortSubjects)
    } catch (error) {
      return {
        quads: [],
        prefixes: {},
        subjects: [],
        error: `Parse error: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }

  private async parse(content: string, syntax: string, sortSubjects: boolean): Promise<RDFParseResult> {
    const { parse } = await loadSemopsEngine()
    let result = parse(content, syntax, BASE_IRI)
    if (syntax === 'trig' && result.errors.length > 0) {
      // N-Quads is the one syntax the Turtle pane accepted that TriG is not a
      // superset of: a fourth term on the line. Taken only when it reads cleanly.
      const quads = parse(content, 'nquads', BASE_IRI)
      if (quads.errors.length === 0) result = quads
    }

    const quads = stableBlankNodes(result.quads, content)
    this.prefixes = Object.keys(result.prefixes).length > 0 ? result.prefixes : declaredPrefixes(content, syntax)
    const parsed: RDFParseResult = {
      quads,
      prefixes: this.prefixes,
      subjects: this.extractSubjects(quads, sortSubjects),
      labels: extractLabels(quads, this.subjectKey),
    }
    if (result.errors.length > 0) {
      // Every caller treats a document with an error as one not to act on, so
      // the error is reported whole; the quads that did parse come with it.
      parsed.error = describeErrors(result.errors, content, syntax)
      parsed.errors = result.errors
    }
    return parsed
  }

  /**
   * Parse DOT format (Graphviz)
   */
  private parseDOT(): RDFParseResult {
    // DOT files are already graph descriptions, so we just return them as is
    return {
      quads: [],
      prefixes: {},
      subjects: [],
      error: undefined
    }
  }

  /**
   * Detect RDF format from content
   */
  private detectFormat(content: string): string {
    if (content.toLowerCase().startsWith('digraph')) {
      return 'dot'
    }
    if (content.startsWith('<') && content.includes('rdf:RDF')) {
      return 'xml'
    }
    if (content.startsWith('{') || content.startsWith('[')) {
      return 'javascript'
    }
    return 'turtle' // Default assumption
  }

  /**
   * Serialize RDF quads to string, with `prefixes` where the format has them.
   */
  async serialize(
    quads: RDFQuad[],
    format: 'turtle' | 'jsonld' | 'xml' | 'javascript',
    prefixes: Record<string, string> = {},
  ): Promise<string> {
    try {
      const { serialize } = await loadSemopsEngine()
      if (format === 'jsonld' || format === 'javascript') {
        // The engine writes JSON-LD on one line; the editor shows it indented.
        return JSON.stringify(JSON.parse(serialize(quads, 'jsonld', prefixes)), null, 2)
      }
      return serialize(quads, format === 'xml' ? 'rdfxml' : 'turtle', prefixes)
    } catch (error) {
      throw new Error(`Serialization error: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * Key a subject the same way extractSubjects does, so labels join up with
   * the subject list: prefixed IRI for named nodes, raw id for blank nodes.
   */
  private subjectKey = (subject: RDFQuad['subject']): string =>
    subject.termType === 'NamedNode'
      ? RDFParser.shrinkIRI(subject.value, this.prefixes)
      : subject.value

  /**
   * Extract unique subjects from quads
   */
  private extractSubjects(quads: RDFQuad[], sort: boolean = false): string[] {
    // Identify blank nodes that are objects (used in other triples)
    const blankNodeObjects = new Set<string>()
    quads.forEach(quad => {
      if (quad.object.termType === 'BlankNode') {
        blankNodeObjects.add(quad.object.value)
      }
    })

    const subjects = new Set<string>()

    quads.forEach(quad => {
      const subject = quad.subject
      // Include NamedNodes
      if (subject.termType === 'NamedNode') {
        subjects.add(RDFParser.shrinkIRI(subject.value, this.prefixes))
      }
      // Include BlankNodes only if they are NOT objects elsewhere (top-level)
      else if (subject.termType === 'BlankNode') {
        if (!blankNodeObjects.has(subject.value)) {
          subjects.add(subject.value) // Keep blank node ID as is
        }
      }
    })

    const subjectList = Array.from(subjects)

    if (sort) {
        return subjectList.sort()
    }

    // Maintain order of appearance (roughly, since Set iteration is insertion order)
    return subjectList
  }

  /**
   * Shrink IRI using prefixes
   */
  static shrinkIRI(iri: string, prefixes: Record<string, string>): string {
    // Longest namespace wins. Namespaces nest (`ex:` <http://x/> alongside
    // `exs:` <http://x/schema#>), and taking the first declared match would
    // shrink <http://x/schema#p> to the misleading `ex:schema#p`.
    let best: [string, string] | undefined
    for (const entry of Object.entries(prefixes)) {
      const [, namespace] = entry
      if (iri.startsWith(namespace) && (!best || namespace.length > best[1].length)) {
        best = entry
      }
    }
    return best ? `${best[0]}:${iri.slice(best[1].length)}` : iri
  }

  /**
   * Expand prefixed name to full IRI
   */
  static expandIRI(prefixed: string, prefixes: Record<string, string>): string {
    const [prefix, localName] = prefixed.split(':')
    const namespace = prefixes[prefix]
    return namespace ? `${namespace}${localName}` : prefixed
  }
}

/**
 * The name the engine gives a blank node the document left anonymous: a random
 * 128-bit number in hex, without leading zeros, so usually 32 digits and one
 * time in sixteen fewer. Sixteen or more covers every length it will produce
 * short of odds around 1e-19.
 */
const GENERATED = /^[0-9a-f]{16,32}$/

/**
 * Blank node ids that come out the same each time the same text is parsed.
 *
 * The app parses the document again on every edit and tab switch, and a blank
 * node picked as a diagram subject has to match the re-parsed quads or it
 * vanishes. A labelled node keeps the document's label (`_:g_00` stays
 * `g_00`), which is what RDF 1.2 reifiers and CONSTRUCT results carry. The
 * engine names an anonymous one (`[]`, `[ ... ]`, an annotation's reifier)
 * afresh on every parse, so those are numbered here instead, `anon-0`,
 * `anon-1`, ..., in the order the document first uses them, skipping any
 * number a document label already has.
 */
function stableBlankNodes(quads: RDFQuad[], content: string): RDFQuad[] {
  const order: string[] = []
  const seen = new Set<string>()
  const visit = (term: RDFTerm) => {
    if (term.termType === 'BlankNode' && !seen.has(term.value)) {
      seen.add(term.value)
      order.push(term.value)
    } else if (term.termType === 'Quad') {
      visit(term.subject)
      visit(term.predicate)
      visit(term.object)
    }
  }
  for (const q of quads) for (const t of [q.subject, q.object, q.graph]) visit(t as RDFTerm)

  // Generated, and not text the document itself contains: a hex label
  // written in the document is the document's.
  const generated = order.filter((label) => GENERATED.test(label) && !content.includes(label))
  if (generated.length === 0) return quads
  const taken = new Set(order)
  const renamed = new Map<string, string>()
  let n = 0
  for (const label of generated) {
    while (taken.has(`anon-${n}`)) n++
    renamed.set(label, `anon-${n++}`)
  }

  const rename = <T extends RDFTerm>(term: T): T => {
    if (term.termType === 'BlankNode') {
      const to = renamed.get(term.value)
      return to === undefined ? term : ({ termType: 'BlankNode', value: to } as T)
    }
    if (term.termType === 'Quad') {
      return {
        ...term,
        subject: rename(term.subject),
        predicate: rename(term.predicate),
        object: rename(term.object),
        graph: rename(term.graph),
      } as T
    }
    return term
  }
  return quads.map((q) => rename(q as RDFTerm) as RDFQuad)
}

/**
 * The prefixes an RDF/XML or JSON-LD document declares, read from its text.
 *
 * SemOps System's parser reports prefixes for Turtle and TriG only, where the
 * parsers this replaced reported RDF/XML's `xmlns:` declarations and JSON-LD's
 * context as well. Without them, every subject of such a document is listed by
 * its full IRI. A JSON-LD context entry counts when its value is an IRI ending
 * in `/` or `#`, which is a namespace rather than a term's own IRI.
 */
function declaredPrefixes(content: string, syntax: string): Record<string, string> {
  const prefixes: Record<string, string> = {}
  if (syntax === 'rdfxml') {
    for (const m of content.matchAll(/\bxmlns:([A-Za-z_][\w.-]*)\s*=\s*(["'])(.*?)\2/g)) prefixes[m[1]] = m[3]
  } else if (syntax === 'jsonld') {
    let doc: unknown
    try {
      doc = JSON.parse(content)
    } catch {
      return prefixes
    }
    const contexts = (d: unknown): unknown[] => {
      const c = d && typeof d === 'object' && !Array.isArray(d) ? (d as Record<string, unknown>)['@context'] : undefined
      return Array.isArray(c) ? c : c ? [c] : []
    }
    const top = Array.isArray(doc) ? doc.flatMap(contexts) : contexts(doc)
    for (const context of top) {
      if (!context || typeof context !== 'object') continue
      for (const [name, iri] of Object.entries(context as Record<string, unknown>)) {
        if (!name.startsWith('@') && typeof iri === 'string' && /^[a-z][a-z0-9+.-]*:\S*[/#]$/i.test(iri)) {
          prefixes[name] = iri
        }
      }
    }
  }
  return prefixes
}

/** The first syntax error, as a sentence, with a count of the rest. */
function describeErrors(errors: SemopsParseError[], content: string, syntax: string): string {
  const [first] = errors
  const more = errors.length > 1 ? ` (and ${errors.length - 1} more)` : ''
  if (syntax === 'jsonld' && /remote context|LoadDocumentCallback/i.test(first.message)) {
    return (
      `Parse error: the remote JSON-LD context ${remoteContext(content) ?? ''} was not fetched: ` +
      'this app makes no network requests of its own. Paste the context into the document instead.'
    )
  }
  return `Parse error: ${first.message}${more}`
}

/** The first context a JSON-LD document names by URL, for the message that says it was not fetched. */
function remoteContext(content: string): string | undefined {
  try {
    const doc = JSON.parse(content) as Record<string, unknown> | Record<string, unknown>[]
    const contexts = (Array.isArray(doc) ? doc : [doc]).flatMap((d) => {
      const c = d?.['@context']
      return Array.isArray(c) ? c : [c]
    })
    return contexts.find((c): c is string => typeof c === 'string')
  } catch {
    return undefined
  }
}
