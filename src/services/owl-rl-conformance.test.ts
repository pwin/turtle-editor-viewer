import { describe, expect, it } from 'vitest'
import { Store, type Quad, type Term } from 'semops-wasm-node'
import fixture from './owl-rl-conformance.json'

/**
 * Show Facts runs SemOps System's OWL 2 RL closure (`Store.entail('owl-rl')`, reasoner.ts).
 * These cases, one or two per OWL 2 RL rule (OWL 2 Profiles, section 4.3), check it against
 * HermiT, a complete OWL 2 DL reasoner, whose answers are recorded in the fixture so the test
 * needs no Java. What the profile promises, and so what is checked:
 *
 * - the same verdict on consistency;
 * - inside OWL 2 RL, exactly the class and property assertions HermiT finds about named
 *   individuals (OWL 2 Profiles, Theorem PR1);
 * - outside it, and for the class hierarchy, nothing HermiT does not find: the rules may find
 *   less, never more.
 *
 * Measured 15 December 2026 on semops-wasm 0.34.2, beside hylar-core 1.2.2 (the editor's
 * reasoner before 2.6.0) and the six reasoners ROBOT runs; the same comparison over the
 * Ontology course's lessons agreed wherever the profile says it must.
 */

const XSD = 'http://www.w3.org/2001/XMLSchema#'
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#'
const OWL = 'http://www.w3.org/2002/07/owl#'
const TYPE = RDF + 'type'
const BUILTIN = /^http:\/\/www\.w3\.org\/(2002\/07\/owl|1999\/02\/22-rdf-syntax-ns|2000\/01\/rdf-schema|2001\/XMLSchema)#/
const OBJECT_PROPERTY_TYPES = ['ObjectProperty', 'TransitiveProperty', 'SymmetricProperty', 'AsymmetricProperty',
  'ReflexiveProperty', 'IrreflexiveProperty', 'InverseFunctionalProperty'].map((t) => OWL + t)

/**
 * SemOps misses these, so they are expected to fail until it does. The rules that make two
 * literals the same (prp-fp, cls-maxc2 on a data property) never meet dt-diff, so two
 * different values for a functional data property, or more values than a data property's
 * maximum cardinality allows, are not reported; and an ill-typed literal is not either
 * (dt-not-type). When one starts to pass, remove it from this list.
 */
const KNOWN_GAPS = new Set(['prp-fp-data', 'cls-maxc-data', 'dt-not-type'])

interface Reference { inconsistent: boolean; T?: string[]; P?: string[]; S?: string[] }
interface Case { rl: boolean; ttl: string; reference: Reference }

const short = (s: string) => s.split('http://example.org/').join('ex:').split(XSD).join('xsd:')
const literal = (t: Extract<Term, { termType: 'Literal' }>) =>
  JSON.stringify(t.value) + (t.language ? '@' + t.language
    : t.datatype.value !== XSD + 'string' && t.datatype.value !== RDF + 'langString' ? `^^<${t.datatype.value}>` : '')
const key = (t: Term) => short(t.termType === 'NamedNode' ? `<${t.value}>` : t.termType === 'Literal' ? literal(t) : `_:${t.value}`)

/** The named classes, properties and individuals the input declares or uses. */
function vocabulary(quads: Quad[]) {
  const classes = new Set<string>(), objectProps = new Set<string>(), dataProps = new Set<string>()
  const individuals = new Set<string>(), notIndividual = new Set<string>()
  const iri = (t: Term) => (t.termType === 'NamedNode' ? t.value : null)
  for (const q of quads) {
    const s = iri(q.subject), p = q.predicate.value, o = iri(q.object)
    if (p === TYPE && o && s) {
      if (o === OWL + 'Class' || o === RDFS + 'Class') { classes.add(s); notIndividual.add(s) }
      else if (OBJECT_PROPERTY_TYPES.includes(o)) { objectProps.add(s); notIndividual.add(s) }
      else if (o === OWL + 'DatatypeProperty') { dataProps.add(s); notIndividual.add(s) }
      else if (o === OWL + 'NamedIndividual') individuals.add(s)
      else if (BUILTIN.test(o)) notIndividual.add(s)
      else { individuals.add(s); classes.add(o) }
    }
    if ([RDFS + 'subClassOf', OWL + 'equivalentClass', OWL + 'disjointWith', OWL + 'complementOf'].includes(p)) {
      for (const c of [s, o]) if (c) { classes.add(c); notIndividual.add(c) }
    }
  }
  for (const q of quads) {
    const p = q.predicate.value
    const named = [q.subject, q.object].filter((t): t is Extract<Term, { termType: 'NamedNode' }> => t.termType === 'NamedNode')
    if (objectProps.has(p) || p === OWL + 'sameAs' || p === OWL + 'differentFrom') for (const t of named) individuals.add(t.value)
    if (dataProps.has(p) && q.subject.termType === 'NamedNode') individuals.add(q.subject.value)
  }
  for (const n of notIndividual) individuals.delete(n)
  for (const c of [...classes]) if (BUILTIN.test(c) && c !== OWL + 'Nothing') classes.delete(c)
  return { classes, objectProps, dataProps, individuals }
}

/** The class assertions (T), property assertions (P) and class hierarchy (S) a closure holds. */
function facts(quads: Quad[], v: ReturnType<typeof vocabulary>) {
  const T = new Set<string>(), P = new Set<string>(), sub = new Map<string, Set<string>>()
  const addSub = (c: string, d: string) => { if (!sub.has(c)) sub.set(c, new Set()); sub.get(c)!.add(d) }
  for (const { subject: s, predicate, object: o } of quads) {
    const p = predicate.value
    if (s.termType !== 'NamedNode') continue
    if (p === TYPE && o.termType === 'NamedNode' && v.individuals.has(s.value) && v.classes.has(o.value)) T.add(`${key(s)} a ${key(o)}`)
    else if ((v.objectProps.has(p) || v.dataProps.has(p)) && v.individuals.has(s.value) &&
      ((o.termType === 'NamedNode' && v.individuals.has(o.value)) || o.termType === 'Literal')) P.add(`${key(s)} ${key(predicate)} ${key(o)}`)
    else if ((p === RDFS + 'subClassOf' || p === OWL + 'equivalentClass') && o.termType === 'NamedNode' && v.classes.has(s.value) && v.classes.has(o.value)) {
      addSub(s.value, o.value)
      if (p === OWL + 'equivalentClass') addSub(o.value, s.value)
    }
  }
  const S = new Set<string>()
  for (const c of sub.keys()) {
    const seen = new Set<string>(), todo = [...sub.get(c)!]
    while (todo.length) { const d = todo.pop()!; if (seen.has(d)) continue; seen.add(d); for (const e of sub.get(d) ?? []) todo.push(e) }
    for (const d of seen) if (d !== c && d !== OWL + 'Thing' && c !== OWL + 'Nothing') S.add(short(`<${c}> ⊑ <${d}>`))
  }
  return { T: [...T].sort(), P: [...P].sort(), S: [...S].sort() }
}

function closure(ttl: string) {
  const store = new Store()
  try {
    store.loadTurtle(fixture.prefixes + '\n' + ttl)
    const asserted = store.match(null, null, null, { termType: 'DefaultGraph', value: '' })
    const report = store.entail('owl-rl', null, null)
    const inferred = store.match(null, null, null, { termType: 'NamedNode', value: report.graph })
    return { inconsistent: report.inconsistencyCount > 0, asserted, all: [...asserted, ...inferred] }
  } finally {
    store.free()
  }
}

const notIn = (xs: string[], ys: string[] = []) => xs.filter((x) => !ys.includes(x))

describe("SemOps System's OWL 2 RL closure against HermiT", () => {
  for (const [name, c] of Object.entries(fixture.cases as Record<string, Case>)) {
    const test = KNOWN_GAPS.has(name) ? it.fails : it
    test(`${name}${c.rl ? '' : ' (outside OWL 2 RL)'}`, () => {
      const got = closure(c.ttl)
      expect(got.inconsistent, 'consistency').toBe(c.reference.inconsistent)
      if (c.reference.inconsistent) return
      const mine = facts(got.all, vocabulary(got.asserted))
      const ref = c.reference
      expect(notIn(mine.T, ref.T), 'class assertions HermiT does not entail').toEqual([])
      expect(notIn(mine.P, ref.P), 'property assertions HermiT does not entail').toEqual([])
      expect(notIn(mine.S, ref.S), 'subclass relations HermiT does not entail').toEqual([])
      if (c.rl) {
        expect(notIn(ref.T ?? [], mine.T), 'class assertions missed').toEqual([])
        expect(notIn(ref.P ?? [], mine.P), 'property assertions missed').toEqual([])
      }
    })
  }
})
