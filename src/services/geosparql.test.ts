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
import { Writer } from 'n3'
import { COURSE, courseHas } from '@/test-support/sparql-course'
import { RDFParser } from './rdf-parser'

const DATA = 'data/bookshop-trail-full.ttl'
const QDIR = 'queries/10-geosparql'
const available = courseHas(DATA, QDIR)

const PREFIXES = `PREFIX bs:   <https://example.org/bookshop-trail/schema#>
PREFIX geo:  <http://www.opengis.net/ont/geosparql#>
PREFIX geof: <http://www.opengis.net/def/function/geosparql/>
`

type Term = { value: string }
type Row = Record<string, Term>
interface Store {
  load(text: string, format: string, base?: string): number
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
 */
const KNOWN_UNBOUND: Record<string, string> = {
  // geof:length(?line) has no unit. GeoSPARQL 1.1 gives geof:length two arguments, and
  // the one-argument form is geof:metricLength, so measuredKm is unbound on every row.
  // The fix is in the course, scripts/queries_geo.py: geof:length(?line, uom:metre) or
  // geof:metricLength(?line).
  'q59-how-long-is-the-trail.rq': 'geof:length called without a unit',
}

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
    const writer = new Writer({ format: 'N-Quads' })
    for (const q of parsed.quads) writer.addQuad(q as never)
    let text = ''
    writer.end((err: Error | null, result: string) => {
      if (err) throw err
      text = result
    })
    const holos = await import('semops-wasm-node')
    store = new holos.Store() as unknown as Store
    store.load(text, 'nquads', undefined)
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
})
