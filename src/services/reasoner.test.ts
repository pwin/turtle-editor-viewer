import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { RDFParser } from './rdf-parser'
import { performReasoning } from './reasoner'
import { useSemopsWasmSource } from './semops-engine'

// The engine is fetched as a Vite asset in the browser; here it is read from disk.
beforeAll(() => {
  useSemopsWasmSource(() => readFile(join(process.cwd(), 'node_modules/semops-wasm/semops_wasm_bg.wasm')))
})

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'

const reason = async (turtle: string) => {
  const { quads, error } = await new RDFParser().parseRDF(turtle, 'turtle')
  expect(error).toBeUndefined()
  return performReasoning(quads)
}

describe('OWL 2 RL reasoning in SemOps', () => {
  it('lists explicit triples with triple terms and text direction intact, and infers', async () => {
    const result = await reason(`PREFIX : <http://ex/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
:Shop rdfs:subClassOf :Business .
:x a :Shop .
:x :founded "1921" {| :by :src |} .
:y :label "مرحبا"@ar--rtl .`)
    expect(result.error).toBeUndefined()

    expect(result.explicitTriples).toContainEqual(
      expect.stringMatching(/^_:\S+ <http:\/\/www\.w3\.org\/1999\/02\/22-rdf-syntax-ns#reifies> <<\( <http:\/\/ex\/x> <http:\/\/ex\/founded> "1921" \)>> \.$/),
    )
    expect(result.explicitTriples).toContain('<http://ex/y> <http://ex/label> "مرحبا"@ar--rtl .')
    expect(result.implicitTriples).toContain(`<http://ex/x> <${RDF}type> <http://ex/Business> .`)
    // Inferred triples are listed as triples: the engine's graph for them is not shown.
    for (const t of result.implicitTriples) expect(t).not.toContain('holos.dev')
    // and nothing asserted is listed again as inferred.
    for (const t of result.explicitTriples) expect(result.implicitTriples).not.toContain(t)
    expect(result.inconsistencyCount).toBe(0)
  }, 30000)

  it('reports a contradiction, and still gives the closure', async () => {
    const result = await reason(`PREFIX : <http://ex/>
PREFIX owl: <http://www.w3.org/2002/07/owl#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
:Cat owl:disjointWith :Dog .
:Kitten rdfs:subClassOf :Cat .
:felix a :Kitten , :Dog .`)
    expect(result.error).toBeUndefined()
    expect(result.inconsistencyCount).toBe(1)
    expect(result.inconsistencies[0].rule).toBe('cax-dw')
    expect(result.inconsistencies[0].message).toContain('http://ex/felix')
    // Only by inference is felix a Cat, and that is in the closure as well.
    expect(result.implicitTriples).toContain(`<http://ex/felix> <${RDF}type> <http://ex/Cat> .`)
  }, 30000)
})
