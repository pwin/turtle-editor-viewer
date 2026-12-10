/**
 * Test fixtures, made the way the app now makes its terms: with SemOps System.
 *
 * `turtle` reads a document with the Node build's `parse`, which is synchronous,
 * so a fixture can be built inline. The term constructors return plain rdf-js
 * data in the shape the engine hands over, so a test sees what the app sees.
 * They replace n3's Parser and DataFactory, which the app no longer carries.
 */
import { parse } from 'semops-wasm-node'
import type { BlankNode, Literal, NamedNode, RDFQuad, RDFTerm } from '@/types'

const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string'
const LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString'

/** Every quad in a Turtle (or TriG) document; throws on a syntax error. */
export function turtle(text: string, base?: string): RDFQuad[] {
  const { quads, errors } = parse(text, 'trig', base) as { quads: RDFQuad[]; errors: { message: string }[] }
  if (errors.length > 0) throw new Error(`fixture does not parse: ${errors[0].message}`)
  return quads
}

export const namedNode = (value: string): NamedNode => ({ termType: 'NamedNode', value })

export const blankNode = (value: string): BlankNode => ({ termType: 'BlankNode', value })

/** A literal with a language tag (given a string) or a datatype (given an IRI), as n3's factory took them. */
export function literal(value: string, languageOrDatatype?: string | NamedNode): Literal {
  const language = typeof languageOrDatatype === 'string' ? languageOrDatatype : ''
  const datatype =
    typeof languageOrDatatype === 'object' ? languageOrDatatype : namedNode(language ? LANG_STRING : XSD_STRING)
  return { termType: 'Literal', value, language, direction: '', datatype }
}

export function quad(
  subject: RDFQuad['subject'],
  predicate: RDFQuad['predicate'],
  object: RDFQuad['object'] | RDFTerm,
  graph: RDFQuad['graph'] = { termType: 'DefaultGraph', value: '' },
): RDFQuad {
  return { termType: 'Quad', value: '', subject, predicate, object: object as RDFQuad['object'], graph }
}
