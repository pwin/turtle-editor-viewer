import { describe, expect, it } from 'vitest'
import { RDFParser } from './rdf-parser'

// The shape a CONSTRUCT over RDF 1.2 annotations produces: the reifier is a
// labelled blank node that is a subject and never an object, so it is one of
// the top-level subjects offered for the diagram.
const RESULT = `@prefix bs: <https://example.org/bookshop-trail/schema#>.
@prefix bt: <https://example.org/bookshop-trail/>.
@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>.
@prefix xsd: <http://www.w3.org/2001/XMLSchema#>.

bt:shop-ex-libris bs:founded "1919"^^xsd:gYear.
_:g_00 rdf:reifies <<(bt:shop-ex-libris bs:founded "1919"^^xsd:gYear)>>;
    bs:claimedBy bt:source-national-register;
    bs:confidence 0.99.
`

describe('RDFParser makes no network requests', () => {
  it('refuses a remote JSON-LD context rather than fetching it', async () => {
    const doc = '{"@context": "https://schema.org/", "@id": "http://ex/x", "name": "x"}'
    const result = await new RDFParser().parseRDF(doc, 'javascript')
    expect(result.error).toContain('was not fetched')
    expect(result.error).toContain('https://schema.org/')
    expect(result.quads).toEqual([])
  })

  it('still parses JSON-LD whose context is inline', async () => {
    const doc = '{"@context": {"name": "http://ex/name"}, "@id": "http://ex/x", "name": "x"}'
    const result = await new RDFParser().parseRDF(doc, 'javascript')
    expect(result.error).toBeUndefined()
    expect(result.quads).toHaveLength(1)
  })
})

describe('RDFParser blank node subjects', () => {
  it('lists a top-level labelled blank node under its document label', async () => {
    const { subjects, error } = await new RDFParser().parseRDF(RESULT, 'turtle')
    expect(error).toBeUndefined()
    expect(subjects).toEqual(['bt:shop-ex-libris', 'g_00'])
  })

  it('gives the same ids when the same text is parsed again', async () => {
    // Two parses, as happens when the SPARQL panel pre-selects a result's
    // subjects and EditorPane then parses the new tab: the selection must
    // still match, anonymous nodes included.
    const first = await new RDFParser().parseRDF(RESULT, 'turtle')
    const second = await new RDFParser().parseRDF(RESULT, 'turtle')
    expect(second.subjects).toEqual(first.subjects)

    const reifier = (r: typeof first) => r.quads.find(q => q.subject.termType === 'BlankNode')!
    expect(reifier(second).subject.value).toBe(reifier(first).subject.value)
  })

  it('does not merge a labelled blank node with an anonymous one', async () => {
    const doc = '_:b0 <http://p> "labelled" . [] <http://p> "anonymous" .'
    const { quads } = await new RDFParser().parseRDF(doc, 'turtle')
    expect(quads.map(q => q.subject.value)).toEqual(['b0', 'b1'])
  })

  it('does not merge them when the label comes after the anonymous node', async () => {
    // The anonymous node is met first, so a parser numbering as it reads would
    // call it b0 and then merge it with the label written further down.
    const doc = '[] <http://p> "anonymous" . _:b0 <http://p> "labelled" .'
    const { quads } = await new RDFParser().parseRDF(doc, 'turtle')
    expect(quads.map(q => [q.subject.value, q.object.value])).toEqual([['b1', 'anonymous'], ['b0', 'labelled']])
  })

  it('numbers anonymous blank nodes per parse, in document order', async () => {
    // Two top-level [] subjects, as owl:AllDisjointClasses axioms are written,
    // plus a nested [ ... ] that is an object and so not a top-level subject.
    const doc = `
      [] a <http://A> .
      [] a <http://B> .
      <http://s> <http://p> [ <http://q> "x" ] .`
    const first = await new RDFParser().parseRDF(doc, 'turtle')
    const second = await new RDFParser().parseRDF(doc, 'turtle')
    expect(first.subjects).toEqual(['b0', 'b1', 'http://s'])
    expect(second.subjects).toEqual(first.subjects)
    const nested = first.quads.find(q => q.object.termType === 'BlankNode')!
    expect(nested.object.value).toBe('b2')
  })

  it('skips a number the document uses as a label, wherever it uses it', async () => {
    const doc = '[] <http://p> 1 .\n[] <http://p> 2 .\n_:b1 <http://p> 3 .'
    const { subjects, error } = await new RDFParser().parseRDF(doc, 'turtle')
    expect(error).toBeUndefined()
    expect(subjects).toEqual(['b0', 'b2', 'b1'])
  })

  it('keeps the TriG and N-Quads the Turtle pane accepted before', async () => {
    const trig = await new RDFParser().parseRDF('<http://g> { <http://a> <http://p> <http://b> }', 'turtle')
    expect(trig.error).toBeUndefined()
    expect(trig.quads[0].graph).toEqual({ termType: 'NamedNode', value: 'http://g' })
    const nquads = await new RDFParser().parseRDF('<http://a> <http://p> <http://b> <http://g> .', 'turtle')
    expect(nquads.error).toBeUndefined()
    expect(nquads.quads[0].graph.value).toBe('http://g')
  })

  it('reports a syntax error with its position, and keeps what parsed', async () => {
    const result = await new RDFParser().parseRDF('<http://a> <http://p> <http://b> .\n<http://c> <http://p> .', 'turtle')
    expect(result.error).toMatch(/^Parse error: /)
    expect(result.errors?.[0].line).toBe(1)
    expect(result.quads).toHaveLength(1)
  })

  it('loses only the statement with a string left open, mid-edit', async () => {
    // A short string cannot span lines, so the error ends at the line break. Before SemOps
    // 0.34.2 everything after the open quote was lost (SemopsSystem #101).
    const doc = [
      '@prefix ex: <http://example.org/t#> .',
      'ex:a ex:p ex:o .',
      'ex:c ex:p "oops .',
      'ex:d ex:p ex:o .',
      'ex:e ex:p "fine" .',
      'ex:f ex:p ex:o .',
    ].join('\n')
    const result = await new RDFParser().parseRDF(doc, 'turtle')
    expect(result.errors).toHaveLength(1)
    expect(result.errors?.[0].line).toBe(2)
    expect(result.subjects).toEqual(['ex:a', 'ex:d', 'ex:e', 'ex:f'])
  })

  it('reads the prefixes an RDF/XML or JSON-LD document declares', async () => {
    const xml = `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:ex="http://ex/">
  <rdf:Description rdf:about="http://ex/a"><ex:p>v</ex:p></rdf:Description>
</rdf:RDF>`
    const fromXml = await new RDFParser().parseRDF(xml, 'xml')
    expect(fromXml.prefixes.ex).toBe('http://ex/')
    expect(fromXml.subjects).toEqual(['ex:a'])

    const jsonld = '{"@context": {"ex": "http://ex/", "name": "http://ex/name"}, "@id": "ex:a", "name": "x"}'
    const fromJson = await new RDFParser().parseRDF(jsonld, 'javascript')
    // A namespace is a prefix; a term's own IRI is not.
    expect(fromJson.prefixes).toEqual({ ex: 'http://ex/' })
    expect(fromJson.subjects).toEqual(['ex:a'])
  })
})
