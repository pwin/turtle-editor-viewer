#!/usr/bin/env node
//
// Every SPARQL_Course query, against the engine the editor runs.
//
//   node scripts/course-corpus.mjs            every chapter
//   node scripts/course-corpus.mjs 10         just chapter 10
//   SPARQL_COURSE=/path/to/course node scripts/course-corpus.mjs
//
// The whole course dataset is loaded into one SemOps System store -- the Turtle files in the
// default graph and the TriG file with its named graphs -- and each query is run once, as a
// user would run it, reporting its time and the shape of its answer (rows, triples or a
// boolean). A query the engine cannot answer is listed with its error. The three that call
// DBpedia with `SERVICE` are among them, by design: the engine fetches nothing itself, and
// in the editor `services/federation.ts` does the fetching, which this script does not.
//
// This was scripts/engine-comparison.mjs, which ran the same corpus on Comunica as well and
// decided the editor's move to HOLOS. That question is settled and Comunica is gone, so this
// keeps the half still worth running: a whole-corpus check after an engine upgrade.
//
// The numbers are wall-clock in a Node process, a proxy for the browser's CPU time.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { Store } from 'semops-wasm-node';

// A sibling checkout by default, as the test suites assume (src/test-support/sparql-course.ts).
const COURSE = process.env.SPARQL_COURSE ?? fileURLToPath(new URL('../../SPARQL_Course', import.meta.url));
const DATA_DIR = join(COURSE, 'data');
const Q_DIR = join(COURSE, 'queries');
const only = process.argv[2];

if (!existsSync(DATA_DIR)) {
  console.error(`no course at ${COURSE}; set SPARQL_COURSE to its path`);
  process.exit(2);
}

/**
 * The whole course dataset: the Turtle files in the default graph, and the TriG file with its
 * named graphs intact. The TriG is not optional: chapters 08 and 12 are about named graphs,
 * and without it `FROM NAMED` and `GRAPH ?g` have nothing to find.
 */
function loadCourse(store) {
  let quads = 0;
  for (const file of readdirSync(DATA_DIR)) {
    const format = file.endsWith('.ttl') ? 'turtle' : file.endsWith('.trig') ? 'trig' : null;
    if (format) quads += store.load(readFileSync(join(DATA_DIR, file), 'utf8'), format);
  }
  return quads;
}

function chapters() {
  return readdirSync(Q_DIR)
    .filter((d) => !only || d.startsWith(only) || d.includes(only))
    .map((d) => ({
      name: d,
      queries: readdirSync(join(Q_DIR, d))
        .filter((f) => f.endsWith('.rq'))
        .map((f) => ({ name: f, text: readFileSync(join(Q_DIR, d, f), 'utf8') })),
    }))
    .filter((c) => c.queries.length > 0);
}

/** The shape of an answer: how many rows or triples, or which boolean. */
function shape(out) {
  if (typeof out === 'boolean') return `ask:${out}`;
  if (!Array.isArray(out)) return `other:${typeof out}`;
  if (out.length === 0) return 'rows:0';
  // CONSTRUCT and DESCRIBE return N-Triples strings; SELECT returns term rows.
  return typeof out[0] === 'string' ? `triples:${out.length}` : `rows:${out.length}`;
}

const store = new Store();
const t0 = performance.now();
const loaded = loadCourse(store);
console.log(`corpus: ${loaded} quads loaded in ${(performance.now() - t0).toFixed(0)} ms, node ${process.versions.node}\n`);

let count = 0;
let total = 0;
let slowest = { name: '', ms: 0 };
const failures = [];

for (const chapter of chapters()) {
  console.log(chapter.name);
  for (const q of chapter.queries) {
    count += 1;
    const where = `${chapter.name}/${q.name}`;
    let answer;
    let ms = 0;
    try {
      const t = performance.now();
      answer = shape(store.query(q.text));
      ms = performance.now() - t;
      total += ms;
      if (ms > slowest.ms) slowest = { name: where, ms };
    } catch (err) {
      answer = `error: ${String(err).split('\n')[0].slice(0, 70)}`;
      failures.push({ where, why: answer });
    }
    const mark = answer.startsWith('error') ? 'XX' : '  ';
    console.log(`  ${mark} ${q.name.slice(0, 58).padEnd(58)} ${ms.toFixed(1).padStart(7)} ms  ${answer}`);
  }
}
store.free();

console.log(`\n${'='.repeat(80)}`);
console.log(`${count} queries: ${count - failures.length} answered, ${failures.length} errored`);
console.log(`${total.toFixed(0)} ms total, ${(total / Math.max(count, 1)).toFixed(1)} ms mean, slowest ${slowest.ms.toFixed(0)} ms ${slowest.name}`);
if (failures.length) {
  console.log(`\ncould not answer (${failures.length}):`);
  for (const f of failures) console.log(`  ${f.where}\n      ${f.why}`);
}
