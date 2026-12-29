/**
 * The algebra the engine actually writes, put through the reader that receives it.
 *
 * `query-algebra.test.ts` works from SSE written into the test, which tests this
 * module's own logic and cannot catch the engine and the reader disagreeing. This
 * is the contract test for that boundary: `sparqlAlgebra` from the same build of
 * SemOps System the browser loads, with Node glue instead of browser glue.
 */
import { describe, expect, it } from 'vitest'
import { sparqlAlgebra } from 'semops-wasm-node'
import { algebraTree, generateAlgebraDot, parseSse, queryPrefixes } from './query-algebra'

describe("the engine's algebra", () => {
  it('reads into a tree for any query form the editor runs', () => {
    const queries = [
      'SELECT ?s WHERE { ?s ?p ?o }',
      'PREFIX ex: <http://ex/> SELECT * WHERE { ?s ex:a ?a OPTIONAL { ?s ex:b ?b } FILTER(?a > 1) } ORDER BY ?s LIMIT 5',
      'PREFIX ex: <http://ex/> SELECT ?t (COUNT(?s) AS ?n) WHERE { ?s ex:town ?t } GROUP BY ?t',
      'PREFIX ex: <http://ex/> CONSTRUCT { ?s ex:p ?o } WHERE { { ?s ex:a ?o } UNION { ?s ex:b ?o } MINUS { ?s ex:c ?x } }',
      'PREFIX ex: <http://ex/> ASK { ?s ex:knows+ ?o }',
      'PREFIX ex: <http://ex/> INSERT DATA { ex:s ex:p 1 }',
    ]
    for (const query of queries) {
      const sse = sparqlAlgebra(query, undefined)
      const tree = algebraTree(parseSse(sse), queryPrefixes(query))
      expect(tree.operator, query).toMatch(/^[a-zA-Z]+$/)
      expect(generateAlgebraDot(tree), query).toMatch(/^digraph QueryAlgebra/)
    }
  })

  it('draws a left join with its required and optional sides', () => {
    const query = 'PREFIX ex: <http://ex/> SELECT * WHERE { ?s ex:a ?a OPTIONAL { ?s ex:b ?b } }'
    const dot = generateAlgebraDot(algebraTree(parseSse(sparqlAlgebra(query, undefined)), queryPrefixes(query)))
    expect(dot).toContain('[label="required"]')
    expect(dot).toContain('[label="optional"]')
    expect(dot).toContain('?s ex:b ?b')
  })

  it('refuses a query that does not parse, saying so', () => {
    expect(() => sparqlAlgebra('SELECT ?s WHERE { ?s ?p }', undefined)).toThrow(/SPARQL syntax error/)
  })
})
