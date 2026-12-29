/**
 * The algebra service: reading SSE, the tree of operators, the diagram, the
 * text laid out for reading, and its colouring. The SSE here is what SemOps
 * System writes; `query-algebra.engine.test.ts` gets it from the engine itself.
 */
import { describe, expect, it } from 'vitest'
import {
  algebraTree,
  formatSse,
  generateAlgebraDot,
  highlightSse,
  parseSse,
  queryPrefixes,
  writeSse,
} from './query-algebra'

const OPTIONAL_FILTER =
  '(project (?s ?a ?b) (filter (> ?a "1"^^<http://www.w3.org/2001/XMLSchema#integer>) ' +
  '(leftjoin (bgp (triple ?s <http://example.org/a> ?a)) (bgp (triple ?s <http://example.org/b> ?b)))))'

describe('parseSse', () => {
  it('reads nested lists, keeping atoms exactly as written', () => {
    expect(parseSse('(project (?s) (bgp (triple ?s ?p ?o)))')).toEqual([
      'project', ['?s'], ['bgp', ['triple', '?s', '?p', '?o']],
    ])
  })

  it('keeps a literal whole: quotes, escapes, a language tag or a datatype', () => {
    expect(parseSse('(a "x \\" y" "b"@en-GB "1"^^<http://www.w3.org/2001/XMLSchema#integer>)')).toEqual([
      'a', '"x \\" y"', '"b"@en-GB', '"1"^^<http://www.w3.org/2001/XMLSchema#integer>',
    ])
  })

  it('keeps an IRI whole, parentheses and all', () => {
    expect(parseSse('(triple <http://e/a(b)> ?p ?o)')).toEqual(['triple', '<http://e/a(b)>', '?p', '?o'])
  })

  it('says what is wrong with text that is not one expression', () => {
    expect(() => parseSse('(a (b)')).toThrow(/never closed/)
    expect(() => parseSse('(a))')).toThrow(/after its expression/)
    expect(() => parseSse(')')).toThrow(/no \( to close/)
  })
})

describe('algebraTree', () => {
  const tree = algebraTree(parseSse(OPTIONAL_FILTER), queryPrefixes('PREFIX ex: <http://example.org/>'))

  it('makes the operators boxes and keeps expressions in them', () => {
    expect(tree.operator).toBe('project')
    expect(tree.detail).toEqual(['?s ?a ?b'])
    const filter = tree.children[0]
    expect(filter.operator).toBe('filter')
    expect(filter.detail).toEqual(['(> ?a 1)'])
  })

  it("writes a basic graph pattern's triples in its box, IRIs under the query's prefixes", () => {
    const leftjoin = tree.children[0].children[0]
    expect(leftjoin.operator).toBe('leftjoin')
    expect(leftjoin.children.map(c => c.detail)).toEqual([['?s ex:a ?a'], ['?s ex:b ?b']])
  })

  it("names a left join's required side and its optional one", () => {
    const leftjoin = tree.children[0].children[0]
    expect(leftjoin.children.map(c => c.role)).toEqual(['required', 'optional'])
  })

  it('leaves an IRI whole when no prefix fits it', () => {
    expect(writeSse('<http://other.example/x>', { ex: 'http://example.org/' })).toBe('<http://other.example/x>')
    expect(writeSse('<http://example.org/a/b>', { ex: 'http://example.org/' })).toBe('<http://example.org/a/b>')
  })
})

describe('generateAlgebraDot', () => {
  it('draws each operator once, edges from the data up, with the roles that matter', () => {
    const dot = generateAlgebraDot(algebraTree(parseSse(OPTIONAL_FILTER)))
    expect(dot).toMatch(/^digraph QueryAlgebra \{/)
    expect(dot).toContain('rankdir="BT"')
    expect(dot.match(/\[label="/g)?.length).toBeGreaterThanOrEqual(5)
    expect(dot).toContain('[label="optional"]')
    expect(dot).toContain('project\\n?s ?a ?b')
  })
})

describe('formatSse', () => {
  it('keeps a short expression on one line and breaks a long one by its operands', () => {
    expect(formatSse(parseSse('(project (?s) (bgp))'))).toBe('(project (?s) (bgp))')
    const long = formatSse(parseSse(OPTIONAL_FILTER), queryPrefixes('PREFIX ex: <http://example.org/>'), 40)
    expect(long.split('\n')[0]).toBe('(project')
    expect(long).toContain('\n  (?s ?a ?b)')
    expect(long).toContain('(bgp (triple ?s ex:a ?a))')
  })
})

describe('highlightSse', () => {
  it('tells operators, variables, IRIs and literals apart, and loses no text', () => {
    const text = '(filter (= ?x "a"@en) (bgp (triple ?x <http://e/p> ex:o)))'
    const tokens = highlightSse(text)
    expect(tokens.map(t => t.text).join('')).toBe(text)
    const kind = (t: string) => tokens.find(x => x.text === t)?.kind
    expect(kind('filter')).toBe('operator')
    expect(kind('bgp')).toBe('operator')
    expect(kind('?x')).toBe('variable')
    expect(kind('"a"@en')).toBe('literal')
    expect(kind('<http://e/p>')).toBe('iri')
    expect(kind('ex:o')).toBe('iri')
    expect(kind('=')).toBe('symbol')
  })
})

describe('queryPrefixes', () => {
  it("reads a query's PREFIX declarations, the empty prefix among them", () => {
    expect(queryPrefixes('PREFIX ex: <http://e/>\nprefix : <http://d/>\nSELECT * {}')).toEqual({
      ex: 'http://e/',
      '': 'http://d/',
    })
  })
})

describe('writeSse on literals', () => {
  it('writes numbers and booleans bare, and other datatypes under a prefix, as Turtle does', () => {
    const XSD = 'http://www.w3.org/2001/XMLSchema#'
    expect(writeSse(`"1"^^<${XSD}integer>`)).toBe('1')
    expect(writeSse(`"-2.5"^^<${XSD}decimal>`)).toBe('-2.5')
    expect(writeSse(`"true"^^<${XSD}boolean>`)).toBe('true')
    expect(writeSse(`"2026-12-29"^^<${XSD}date>`)).toBe('"2026-12-29"^^xsd:date')
    expect(writeSse(`"x"^^<http://example.org/t>`, { ex: 'http://example.org/' })).toBe('"x"^^ex:t')
    expect(writeSse(`"01x"^^<${XSD}integer>`)).toBe('"01x"^^xsd:integer')
    expect(writeSse('"a"@en')).toBe('"a"@en')
  })
})
