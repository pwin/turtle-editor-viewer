import { describe, expect, it } from 'vitest'
import type { RDFQuad } from '@/types'
import { literal, namedNode, quad, turtle } from '@/test-support/rdf'
import { RDFParser } from './rdf-parser'
import { describeLoadFailure, findRelativeIris } from './relative-iri'

/**
 * Triples of IRIs, any of them relative. The parser resolves every relative
 * IRI against its base, so a graph that has one is built by hand: that graph,
 * arriving some other way, is what this net is for.
 */
const iris = (...triples: [string, string, string][]): RDFQuad[] =>
  triples.map(([s, p, o]) => quad(namedNode(s), namedNode(p), namedNode(o)))

describe('findRelativeIris', () => {
  it('finds none in an absolute graph', () => {
    expect(findRelativeIris(iris(['http://ex/a', 'http://ex/p', 'http://ex/b']))).toEqual([])
  })

  it('finds one in any position', () => {
    expect(findRelativeIris(iris(['a', 'http://ex/p', 'http://ex/b']))).toEqual(['a'])
    expect(findRelativeIris(iris(['http://ex/a', 'p', 'http://ex/b']))).toEqual(['p'])
    expect(findRelativeIris(iris(['http://ex/a', 'http://ex/p', 'b']))).toEqual(['b'])
  })

  it('ignores blank nodes and literal text that looks relative', () => {
    const quads = turtle('_:b0 <http://ex/p> "hasChild" . <http://ex/a> <http://ex/p> "_:b1" .')
    expect(findRelativeIris(quads)).toEqual([])
  })

  it("checks a literal's datatype, which is an IRI", () => {
    const quads = [quad(namedNode('http://ex/a'), namedNode('http://ex/p'), literal('1', namedNode('myType')))]
    expect(findRelativeIris(quads)).toEqual(['myType'])
  })

  it('looks inside an RDF 1.2 triple term', () => {
    const inner = quad(namedNode('http://ex/a'), namedNode('relativePredicate'), literal('x'))
    const quads = [quad(namedNode('http://ex/s'), namedNode('http://ex/p'), inner)]
    expect(findRelativeIris(quads)).toEqual(['relativePredicate'])
  })

  it('reports each term once and stops at the limit', () => {
    const quads = iris(['a', 'p', 'b'], ['a', 'p', 'c'], ['a', 'p', 'd'])
    expect(findRelativeIris(quads)).toEqual(['a', 'p', 'b', 'c', 'd'])
    expect(findRelativeIris(quads, 2)).toHaveLength(2)
  })
})

describe('describeLoadFailure', () => {
  const engineError = new Error('<hasChild>: No scheme found in an absolute IRI')

  it('names the relative IRIs and what to do, keeping the engine text', () => {
    const message = describeLoadFailure(engineError, iris(['http://ex/a', 'hasChild', 'http://ex/b']))
    expect(message).toContain('<hasChild>')
    expect(message).toContain('no scheme')
    expect(message).toContain('@base')
    expect(message).toContain('No scheme found')
  })

  it('agrees with itself about singular and plural', () => {
    expect(describeLoadFailure(engineError, iris(['a', 'http://ex/p', 'http://ex/b']))).toContain('an IRI with no scheme')
    expect(describeLoadFailure(engineError, iris(['a', 'p', 'http://ex/b']))).toContain('IRIs with no scheme')
  })

  it('leaves a failure with another cause as it was', () => {
    const other = new Error('out of memory')
    expect(describeLoadFailure(other, iris(['http://ex/a', 'http://ex/p', 'http://ex/b']))).toBe('out of memory')
  })

  it('is reached by the engine refusing such a graph, as the SPARQL store does', async () => {
    const holos = await import('semops-wasm-node')
    const store = new holos.Store()
    const quads = iris(['http://ex/a', 'hasChild', 'http://ex/b'])
    try {
      expect(() => store.addAll(quads)).toThrow()
      try {
        store.addAll(quads)
      } catch (error) {
        expect(describeLoadFailure(error, quads)).toContain('<hasChild>')
      }
    } finally {
      store.free()
    }
  })
})

describe('the parsers resolve relative IRIs, so this net is never reached', () => {
  const absolute = async (text: string, language: 'turtle' | 'javascript') => {
    const result = await new RDFParser().parseRDF(text, language)
    expect(result.error).toBeUndefined()
    expect(result.quads.length).toBeGreaterThan(0)
    return findRelativeIris(result.quads)
  }

  it('Turtle: a relative predicate gets the base', async () => {
    expect(await absolute('<http://ex/a> <hasChild> <http://ex/b> .', 'turtle')).toEqual([])
  })

  it('Turtle: an empty @base is still resolved', async () => {
    expect(await absolute('@base <> .\n<a> <b> <c> .', 'turtle')).toEqual([])
  })

  it('JSON-LD: a relative @base and @id are resolved too', async () => {
    // Left to itself this parser resolves against a placeholder scheme and
    // strips it again, which produced terms the engines refuse.
    const doc = '{"@context":{"@base":"","p":"http://ex/p"},"@id":"a","p":{"@id":"b"}}'
    expect(await absolute(doc, 'javascript')).toEqual([])
  })
})
