import { useState, useCallback, useRef } from 'react';
import type { RDFQuad } from '@/types';
import { quadsToTurtle, resultVars, termToResult, type ResultRow } from '@/utils/sparql-results';
import { loadSemopsEngine } from '@/services/semops-engine';
import { runFederatedQuery, type FederatableStore } from '@/services/federation';
import { describeLoadFailure } from '@/services/relative-iri';

export interface SparqlResult {
  head?: { vars: string[] };
  results?: { bindings: ResultRow[] };
  rdfResult?: string;
  booleanResult?: boolean;
}

/** As much of holos-wasm as this hook uses beyond what federation needs. */
interface HolosStore extends FederatableStore {
  /** Add rdf-js quads in one crossing, returning how many were new. */
  addAll(quads: RDFQuad[]): number;
  /** A boolean for ASK, N-Triples strings for CONSTRUCT/DESCRIBE, term rows for SELECT. */
  query(query: string, base?: string): unknown;
  /** The plan as JSON, with the statistics from running it. */
  explain(query: string, base?: string): string;
  readonly size: number;
  free?: () => void;
}

/** A SELECT row: variable name to a term in rdf-js shape, with unbound variables absent. */
type HolosTerm = {
  termType: string;
  value: string;
  language?: string;
  /** `'ltr'`, `'rtl'`, or empty when the literal has none. Supplied since holos-wasm 0.19.0. */
  direction?: string;
  datatype?: { value: string };
};
type HolosRow = Record<string, HolosTerm>;

/**
 * Runs a query against the open document, in HOLOS, SemOps System's SPARQL 1.2 engine.
 *
 * # What it answers
 *
 * `scripts/course-corpus.mjs` runs the whole SPARQL_Course corpus through it, and should be
 * rerun after an engine upgrade rather than trusted: on SemOps 0.34.1, 132 of the 135
 * queries answer, a few milliseconds each, and the other three are the `SERVICE` queries,
 * which need the fetching described below. Among what that covers:
 *
 *   * **GeoSPARQL.** 73 of GeoSPARQL 1.1's 74 `geof:` functions, the topology properties and
 *     the spatial aggregates; chapter 10 of the course runs here (`geosparql.test.ts`).
 *   * **CONSTRUCT deduplicates.** SPARQL 1.1 16.2 returns *a graph*, and a graph is a set, so
 *     duplicate instantiations of the template collapse.
 *   * **`SERVICE SILENT` is silent**, and **`FROM NAMED` works**.
 *
 * It replaced Comunica here, on a measurement over the same corpus kept in git history.
 *
 * # `SERVICE`, and who fetches
 *
 * A wasm build has no HTTP client, so the engine cannot reach an endpoint however the query is
 * written. It instead reports the `(endpoint, query)` pairs a federated query wants, and
 * `services/federation.ts` fetches them against an allow-list and hands them back until nothing
 * is outstanding -- see `runFederatedQuery` for why a pass with anything pending is discarded
 * rather than shown.
 *
 * The keys go with the question, from holos-wasm 0.20.0. A `SERVICE` clause used to be sent as
 * written, so one that is only selective once the join above it has rows -- `q105` in the course
 * -- asked DBpedia for every population it holds, got the ten thousand it chose to return, and
 * found none of the three towns among them. The engine now evaluates the local part first and
 * sends the keys as a `VALUES` block, which is a bound join; nothing is required of this file,
 * because the query the engine reports as pending already has them in it.
 */
export function useSparqlEngine() {
  const [results, setResults] = useState<SparqlResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isExecuting, setIsExecuting] = useState(false);

  // One store per graph, rebuilt only when the quads change.
  //
  // The quads go in as rdf-js objects, in one crossing (`addAll`, since SemOps 0.34.0), where
  // they used to be written out as N-Quads by n3 and parsed again on the other side. Keyed on
  // the array's identity, because the caller holds one array across runs and a new graph is a
  // new array. The old store is freed first, because WASM linear memory never shrinks -- an
  // abandoned store is heap the tab holds until it closes.
  const cached = useRef<{ key: RDFQuad[]; store: HolosStore } | null>(null);

  const storeFor = useCallback(async (quads: RDFQuad[]): Promise<HolosStore> => {
    if (cached.current && cached.current.key === quads) return cached.current.store;
    cached.current?.store.free?.();
    cached.current = null;

    // Loaded through services/semops-engine, which instantiates the binary by hand -- the
    // package's own entry module uses the ESM-integration proposal for Wasm, which Vite
    // cannot build. The parser and the SHACL validator are in the same module and share it.
    const { Store } = await loadSemopsEngine();
    const store = new Store() as unknown as HolosStore;
    if (quads.length > 0) {
      try {
        store.addAll(quads);
      } catch (error) {
        // A graph with a relative IRI is refused whole. Say which IRIs, and what to do.
        store.free?.();
        throw new Error(describeLoadFailure(error, quads));
      }
    }
    cached.current = { key: quads, store };
    return store;
  }, []);

  const executeQuery = useCallback(async (query: string, quads: RDFQuad[], prefixes: Record<string, string> = {}) => {
    setIsExecuting(true);
    setError(null);
    try {
      const store = await storeFor(quads);
      // No DESCRIBE rewriting: holosdb answers DESCRIBE itself. The previous engine did not,
      // so this hook turned `DESCRIBE <uri>` into a CONSTRUCT with a regex, which got the
      // common shapes right and quietly mangled the rest.
      const out = await runFederatedQuery(store, query);

      if (typeof out === 'boolean') {
        const resultObj = { booleanResult: out };
        setResults(resultObj as SparqlResult);
        return resultObj;
      }

      if (!Array.isArray(out)) {
        throw new Error('Unsupported query type');
      }

      // CONSTRUCT and DESCRIBE come back as N-Triples strings, one per triple with no trailing
      // separator; SELECT comes back as term rows.
      if (out.length > 0 && typeof out[0] === 'string') {
        const nt = (out as string[]).map((line) => `${line} .`).join('\n');
        const { parse } = await loadSemopsEngine();
        const read = parse(nt, 'ntriples');
        if (read.errors.length > 0) throw new Error(`The result could not be read: ${read.errors[0].message}`);
        const constructed = read.quads;
        // Serialised here rather than by the engine's own `queryRdf`, because this applies the
        // open document's prefixes, which is what a reader of the result pane expects.
        const resultObj = { rdfResult: await quadsToTurtle(constructed, prefixes) };
        setResults(resultObj as SparqlResult);
        return resultObj;
      }

      const rows = out as HolosRow[];
      const vars = resultVars(rows);
      const bindings: ResultRow[] = rows.map((row) => {
        const encoded: ResultRow = {};
        for (const v of vars) {
          const term = row[v];
          // termToResult takes rdf-js terms, which is what the binding returns, so every term
          // kind it knows -- a literal's language, its datatype -- is encoded without this
          // hook deciding what a term is.
          if (term) encoded[v] = termToResult(term as never);
        }
        return encoded;
      });

      const resultObj = { head: { vars }, results: { bindings } };
      setResults(resultObj);
      return resultObj;
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      throw e;
    } finally {
      setIsExecuting(false);
    }
  }, [storeFor]);

  /**
   * The query plan, with the row counts and timings from running it.
   *
   * It runs the query. The engine gathers the statistics as rows pass through
   * the operators, so a plan serialised before the results are drained reports
   * zeroes throughout -- which is why this costs a full execution and reports
   * what that execution did rather than what the planner intended.
   *
   * `SERVICE` is not resolved here: `explain` is the engine's own entry point
   * and has no way to hand pending requests back to the host, so a federated
   * query explains its local part and shows the service operator unevaluated.
   */
  const explainQuery = useCallback(async (query: string, quads: RDFQuad[]): Promise<string> => {
    const store = await storeFor(quads);
    return store.explain(query, undefined);
  }, [storeFor]);

  return { executeQuery, explainQuery, results, error, isExecuting };
}
