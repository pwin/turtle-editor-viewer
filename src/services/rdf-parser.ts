import type { RDFQuad } from '@/types'
import { extractLabels } from '@/utils/label-utils'
import { loadSemopsEngine, type ParseError } from './semops-engine'

export interface RDFParseResult {
  quads: RDFQuad[]
  prefixes: Record<string, string>
  subjects: string[]
  /** The first syntax error, as a sentence, when there was any. */
  error?: string
  /** Every syntax error, with zero-based lines and columns, as editors count them. */
  errors?: ParseError[]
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
 *
 * Blank-node ids are the engine's, and the app relies on them coming out the
 * same each time the same text is parsed: it parses again on every edit and
 * tab switch, and a blank node picked as a diagram subject has to match the
 * re-parsed quads or it vanishes. A labelled node keeps the document's label
 * (`_:g_00` stays `g_00`); an anonymous one (`[]`, `[ ... ]`, an annotation's
 * reifier) is numbered `b0`, `b1`, ... in document order, skipping every label
 * the document uses, wherever it uses it. That is SemOps System's behaviour
 * from 0.34.1; before it, anonymous nodes were named at random on every parse
 * and this class numbered them itself.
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

    const { quads } = result
    this.prefixes = result.prefixes
    const parsed: RDFParseResult = {
      quads,
      prefixes: this.prefixes,
      subjects: this.extractSubjects(quads, sortSubjects),
      labels: extractLabels(quads, this.subjectKey),
    }
    if (result.errors.length > 0) {
      // Every caller treats a document with an error as one not to act on, so
      // the error is reported whole; the quads that did parse come with it.
      const errors = explainErrors(result.errors, content)
      parsed.error = describeErrors(errors, content, syntax)
      parsed.errors = errors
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

/** The first syntax error, as a sentence, with a count of the rest. */
function describeErrors(errors: ParseError[], content: string, syntax: string): string {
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

/**
 * The errors, each with a hint added where the parser's own message does not say
 * what went wrong.
 *
 * The one case so far: a dot after `VERSION`, `PREFIX` or `BASE`. Written
 * without `@` they take no closing dot, and RDF 1.2 Turtle refuses it, but the
 * parser reports only the dot (". is not a valid subject or graph name"), and
 * the `@prefix ... .` lines most documents start with make it an easy slip.
 */
export function explainErrors(errors: ParseError[], content: string): ParseError[] {
  const lines = content.split(/\r?\n/)
  return errors.map((error) => {
    const directive = dotAfterDirective(error, lines)
    if (!directive) return error
    const message =
      `${error.message}. ${directive} takes no closing dot: remove it, ` +
      `or write @${directive.toLowerCase()}, which does.`
    return { ...error, message }
  })
}

/** The directive a stray dot closes, when the error is that dot. */
function dotAfterDirective(error: ParseError, lines: string[]): string | undefined {
  // Only while the parser's message is the bare one: if it learns to say this
  // itself, the hint would only repeat it.
  if (!/is not a valid subject or graph name/.test(error.message)) return undefined
  if (lines[error.line]?.[error.column] !== '.') return undefined
  // What came before the dot, skipping blank lines and comments: the dot can
  // sit on a line of its own.
  const before = [lines[error.line].slice(0, error.column), ...lines.slice(0, error.line).reverse()]
  for (const line of before) {
    const text = line.trim()
    if (text === '' || text.startsWith('#')) continue
    return /^(VERSION|PREFIX|BASE)\b/i.exec(text)?.[1].toUpperCase()
  }
  return undefined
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
