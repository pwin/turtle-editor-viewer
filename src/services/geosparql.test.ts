/**
 * GeoSPARQL in the editor: chapter 10 of the SPARQL course, run through the app's own
 * parse -> store -> query pipeline against data/bookshop-trail-full.ttl.
 *
 * A row count is not enough here. A `geof:` function given an argument it does not accept
 * -- a missing unit, a unit IRI it does not know -- raises an expression error, and an error
 * in a `BIND` leaves the variable unbound. The query still returns every row it promised,
 * with one column empty and nothing said. So each query is checked for the row count its
 * header documents *and* for a projected column that is ever unbound.
 *
 * The course lives outside this repo (see `test-support/sparql-course`); the suite is
 * skipped, with a warning, if it is absent.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { RDFQuad } from '@/types'
import { COURSE, courseHas } from '@/test-support/sparql-course'
import { RDFParser } from './rdf-parser'

const DATA = 'data/bookshop-trail-full.ttl'
const QDIR = 'queries/10-geosparql'
const available = courseHas(DATA, QDIR)

const PREFIXES = `PREFIX bs:   <https://example.org/bookshop-trail/schema#>
PREFIX geo:  <http://www.opengis.net/ont/geosparql#>
PREFIX geof: <http://www.opengis.net/def/function/geosparql/>
`

type Term = { value: string; termType?: string; datatype?: { value: string } }
type Row = Record<string, Term>
interface Store {
  addAll(quads: RDFQuad[]): number
  query(query: string, base?: string): unknown
  free(): void
}

/**
 * The variables a SELECT projects: the plain ones at the top level of its clause, and each
 * expression's `AS` alias -- not the variables inside an expression, which are not columns.
 */
function projected(query: string): string[] {
  const clause = /\bSELECT\b([\s\S]*?)\bWHERE\b/i.exec(query.replace(/#.*$/gm, ''))?.[1] ?? ''
  const vars: string[] = []
  let depth = 0
  for (const token of clause.match(/\(|\)|\bAS\s+\?\w+|\?\w+/gi) ?? []) {
    if (token === '(') depth++
    else if (token === ')') depth--
    else if (/^AS/i.test(token)) vars.push(token.replace(/^AS\s+\?/i, ''))
    else if (depth === 0) vars.push(token.slice(1))
  }
  return vars
}

/** `RETURNS  12 rows` in a query's header. */
const documentedRows = (query: string) => Number(/^#\s+RETURNS\s+(\d+)\s+rows/m.exec(query)?.[1])

const queries = available
  ? readdirSync(join(COURSE, QDIR))
      .filter(f => f.endsWith('.rq'))
      .map(f => ({ name: f, text: readFileSync(join(COURSE, QDIR, f), 'utf8') }))
  : []

/**
 * Course queries known to leave a column unbound, with the reason. Each is an expected
 * failure, so the day the course is fixed the test fails and says to take the entry out.
 *
 * Empty now. q59 was here: it called geof:length(?line) with no unit, so ?measuredKm was
 * unbound on every row, and the course (branch q59-length-unit, ee596a5) now passes the
 * metre. A course checkout from before that fix fails q59 here, saying which column.
 */
const KNOWN_UNBOUND: Record<string, string> = {}

describe.skipIf(!available)('GeoSPARQL: chapter 10 of the SPARQL course', () => {
  let store: Store
  const select = (query: string): Row[] => {
    const out = store.query(query, undefined)
    if (!Array.isArray(out)) throw new Error(`expected SELECT rows, got ${typeof out}`)
    return out as Row[]
  }

  // Parsed once: the file is 5,000 quads, and every test reads the same graph.
  beforeAll(async () => {
    const parsed = await new RDFParser().parseRDF(readFileSync(join(COURSE, DATA), 'utf8'), 'turtle')
    expect(parsed.error).toBeUndefined()
    // As useSparqlEngine loads the document: the parsed quads, in one crossing.
    const holos = await import('semops-wasm-node')
    store = new holos.Store() as unknown as Store
    store.addAll(parsed.quads)
  }, 30_000)

  afterAll(() => store?.free())

  for (const q of queries) {
    const test = q.name in KNOWN_UNBOUND ? it.fails : it
    test(`${q.name} returns its documented rows, every column bound`, () => {
      const rows = select(q.text)
      expect(rows.length, 'the RETURNS line in its header').toBe(documentedRows(q.text))
      for (const v of projected(q.text)) {
        const unbound = rows.filter(r => !(v in r)).length
        expect(unbound, `?${v} unbound in ${unbound} of ${rows.length} rows`).toBe(0)
      }
    })
  }

  it('q58 finds nothing because the data is consistent, not because sfWithin failed', () => {
    // An error inside FILTER(!...) also removes the row, so zero rows proves nothing alone.
    // The positive form must find every settlement, as the query's own note says.
    // Comments out first: the header's diagram spells the negated filter too.
    const q58 = queries.find(q => q.name.startsWith('q58'))!.text.replace(/^#.*$/gm, '')
    const positive = q58.replace('!geof:sfWithin', 'geof:sfWithin')
    expect(positive).not.toBe(q58)
    expect(select(positive)).toHaveLength(30)
  })

  it('q60 reads EPSG:27700 and CRS84 as the same places', () => {
    const rows = select(queries.find(q => q.name.startsWith('q60'))!.text)
    expect(rows.length).toBeGreaterThan(0)
    for (const r of rows) expect(Number(r.metresApart.value)).toBeLessThanOrEqual(1)
  })

  it('geof:metricLength, the one-argument length GeoSPARQL 1.1 defines, answers q59', () => {
    const rows = select(`${PREFIXES}
      SELECT ?seg (geof:metricLength(?line) AS ?metric)
                  (geof:length(?line, <http://www.opengis.net/def/uom/OGC/1.0/metre>) AS ?metres)
      WHERE { ?seg a bs:TrailSegment ; geo:hasDefaultGeometry/geo:asWKT ?line }`)
    expect(rows.length).toBeGreaterThan(0)
    for (const r of rows) {
      expect(Number(r.metric.value)).toBeGreaterThan(0)
      expect(Number(r.metric.value)).toBeCloseTo(Number(r.metres.value), 6)
    }
  })

  it('measures in QUDT and EPSG units as well as OGC ones, and leaves an unknown unit unbound', () => {
    // GeoSPARQL 1.1 recommends QUDT (section 10.3); SemOps System takes it from 0.34.2.
    const [row] = select(`${PREFIXES}
      SELECT (geof:length(?line, <http://www.opengis.net/def/uom/OGC/1.0/metre>) AS ?ogc)
             (geof:length(?line, <http://qudt.org/vocab/unit/M>) AS ?qudt)
             (geof:length(?line, <http://qudt.org/vocab/unit/KiloM>) AS ?km)
             (geof:length(?line, <http://www.opengis.net/def/uom/EPSG/0/9001>) AS ?epsg)
             (geof:length(?line, <http://example.org/not-a-unit>) AS ?unknown)
      WHERE { ?seg a bs:TrailSegment ; geo:hasDefaultGeometry/geo:asWKT ?line } LIMIT 1`)
    const metres = Number(row.ogc.value)
    expect(metres).toBeGreaterThan(0)
    expect(Number(row.qudt.value)).toBeCloseTo(metres, 6)
    expect(Number(row.epsg.value)).toBeCloseTo(metres, 6)
    expect(Number(row.km.value)).toBeCloseTo(metres / 1000, 6)
    expect(row.unknown).toBeUndefined()
  })

  it('answers the GeoSPARQL 1.1 functions and aggregates that arrived in SemOps 0.34.0', () => {
    const [row] = select(`${PREFIXES}
      SELECT (COUNT(?s) AS ?n) (geof:aggBoundingBox(?point) AS ?box) (geof:aggCentroid(?point) AS ?centre)
             (SAMPLE(geof:geometryType(?point)) AS ?type) (MIN(geof:minX(?point)) AS ?west)
      WHERE { ?s a bs:Settlement ; geo:hasDefaultGeometry/geo:asWKT ?point }`)
    expect(Number(row.n.value)).toBeGreaterThan(0)
    expect(row.box.value).toMatch(/POLYGON/)
    expect(row.centre.value).toMatch(/POINT/)
    expect(row.type.value).toBe('http://www.opengis.net/ont/sf#Point')
    expect(Number(row.west.value)).toBeLessThan(0)
  })

  it('gives every settlement an AusPIX cell with geof:asDGGS, the 74th function (SemOps 0.35.0)', () => {
    const rows = select(`${PREFIXES}
      PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
      SELECT ?s (geof:asDGGS(?point, "https://w3id.org/dggs/auspix"^^xsd:anyURI) AS ?cell)
      WHERE { ?s a bs:Settlement ; geo:hasDefaultGeometry/geo:asWKT ?point }`)
    expect(rows.length).toBeGreaterThan(0)
    for (const r of rows) {
      expect(r.cell?.termType).toBe('Literal')
      expect(r.cell?.datatype?.value).toBe('http://www.opengis.net/ont/geosparql#dggsLiteral')
      expect(r.cell?.value).toMatch(/^<https:\/\/w3id\.org\/dggs\/auspix> CELL \([NOPQRS]\d+\)$/)
    }
  })
})

describe('geof:asDGGS against a published cell', () => {
  it("puts Sydney in SemOps System's own example cell, R8607062707", async () => {
    // The example in SemopsSystem #114: Sydney at resolution 10, about 160 m across.
    const { loadSemopsEngine } = await import('./semops-engine')
    const { Store } = await loadSemopsEngine()
    const store = new Store()
    try {
      store.load('<urn:sydney> <http://www.opengis.net/ont/geosparql#asWKT> "POINT(151.2093 -33.8688)"^^<http://www.opengis.net/ont/geosparql#wktLiteral> .', 'ntriples', null)
      const [row] = store.query(`${PREFIXES} PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
        SELECT (geof:asDGGS(?w, "https://w3id.org/dggs/auspix"^^xsd:anyURI) AS ?cell) WHERE { <urn:sydney> geo:asWKT ?w }`) as Array<Record<string, { value: string }>>
      expect(row.cell.value).toBe('<https://w3id.org/dggs/auspix> CELL (R8607062707)')
    } finally {
      store.free()
    }
  })
})
