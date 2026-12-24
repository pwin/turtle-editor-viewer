# Security

The Turtle Editor Viewer is a static, single-page web application. It is designed to be usable with data that must not leave the user's machine, and to be deployable on a network with no route to the internet. This document records the threat model, the controls in place, and how to verify them. The plain-English version for users is section 8 of [USER_GUIDE.md](USER_GUIDE.md).

## Threat model

Two things are untrusted:

1. **RDF content**: anything typed, pasted, opened from disk, or fetched from a URL, including URLs carried in a link (`?dot=`, `?rdfa=`, `?shapes=`). It may be crafted by an attacker who wants to run code in the app's origin or to exfiltrate what the user has loaded. A shapes graph is content of this kind too, and under the *rules* inference modes it is also a program the engine runs; see below.
2. **The network**: the app must not contact any server the user has not explicitly named, and must not depend on any third-party host to function.

Out of scope: the browser itself, the web server hosting the app, and the SPARQL endpoints a user chooses to query with `SERVICE`.

## Network posture

**The app makes no network requests of its own.** Every asset it needs (JavaScript, CSS, fonts, the Monaco editor, viz.js, and the SPARQL and SHACL engine, one WebAssembly module) is served from the deployed folder on the same origin.

Outbound requests happen only when the user asks for them:

| Trigger | What is sent | To where |
|---|---|---|
| *Load URL*, `?dot=`, `?rdfa=`, `?shapes=` | A GET for that URL | The address given |
| `SERVICE <endpoint>` in a query the user runs | The `SERVICE` pattern and the bindings needed to evaluate it | The endpoint named |

Implicit requests that libraries would otherwise make have been removed:

- **The engine has no network client and no telemetry.** All RDF handling (parsing and writing every syntax, SPARQL, OWL 2 RL reasoning and SHACL) runs in `semops-wasm`, from [SemOps System](https://github.com/pwin/SemopsSystem) ([semops-engine.ts](src/services/semops-engine.ts)); the app carries no other RDF library. SemOps System's server exports OpenTelemetry over OTLP/HTTP, but that code is in `holos-server`, which no WebAssembly crate depends on: 0.31.0's wasm dependency tree had no HTTP client, async runtime or telemetry crate, and 0.36.0's binary carries none of the server's HTTP or telemetry crates (checked below). The module can do only what its imports let it: the clock, `crypto.getRandomValues`, `console.error` for a panic, object, array and error constructors; since 0.34.0, reading the JavaScript values the page passes it (iterating them, reading their properties, testing their types), which its graph API needs to take rdf-js terms; since 0.34.1, `JSON.parse` and `JSON.stringify`, with which that API passes quads in one crossing; and since 0.36.0, one more test of a value's type, whether it is a string. Each of those was read in the glue of the release that added it, before the upgrade. [semops-engine.containment.test.ts](src/services/semops-engine.containment.test.ts) checks that on every upgrade. It fails if the module asks for an import outside that reviewed set or loads a module other than its own glue, if the glue names any network or DOM API, or if the binary carries the server's telemetry or HTTP crates. It also drives the engine every way a query or shapes graph could reach out (`SERVICE`, federated `SERVICE`, `LOAD <https://…>`, `SERVICE` in a shape's constraint, target or rule) with `fetch` trapped, and fails if anything is fetched.
- **`SERVICE` is fetched by the page, not the engine.** The engine reports the `(endpoint, query)` pairs a federated query needs; [federation.ts](src/services/federation.ts) calls only `https` endpoints on its allow-list (DBpedia, Wikidata) and refuses the rest. A plain query's `SERVICE`, and a `LOAD` of a remote document, are refused by the engine itself.

- **prefix.cc lookups**: no dependency that makes them remains. The one that did came in with a library since removed, and the build-time stub that stood in for it went with it.
- **Remote JSON-LD contexts** cannot be fetched: the parser is the engine's, which has no HTTP client, so a remote `@context` is refused, and [src/services/rdf-parser.ts](src/services/rdf-parser.ts) turns that into an error asking for the context inline.
- **Monaco** is self-hosted from `public/monaco/vs` ([scripts/setup-monaco.mjs](scripts/setup-monaco.mjs)); `@monaco-editor/react`'s default CDN path is overridden in [MonacoEditorComponent.tsx](src/components/editor/MonacoEditorComponent.tsx). The CSP would refuse the CDN script anyway.
- **The SHACL engine** rejects `SERVICE` inside `sh:sparql` constraints (engine behaviour, verified), so a shapes graph cannot cause a request. The same pre-binding check applies to a `sh:SPARQLTarget` and to the `CONSTRUCT` of a `sh:SPARQLRule` (verified), so switching the **Inference** dropdown to *rules* does not open a network path either. `SERVICE` in a query the user runs from the SPARQL panel is unaffected and remains allowed.
- **`?inference=`** in a link is compared with the four known modes (`none`, `rdfs`, `rules`, `rules-iterated`); any other value is ignored with a console warning ([EditorPane.tsx](src/components/editor/EditorPane.tsx)). It selects an engine option and is never interpolated into a query or the page.

No analytics, telemetry, error reporting, cookies or local storage.

## Content Security Policy

[index.html](index.html) carries:

```
default-src 'self';
script-src 'self' 'wasm-unsafe-eval';
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:;
font-src 'self' data:;
worker-src 'self' blob:;
connect-src 'self' https: http:;
object-src 'none';
base-uri 'self';
form-action 'none'
```

- `script-src 'self'`: no inline scripts, no `javascript:` URLs, no `eval`/`new Function`. `'wasm-unsafe-eval'` allows WebAssembly compilation (the SPARQL and SHACL engine) without allowing JavaScript eval.
- `connect-src 'self' https: http:` is what `SERVICE` and *Load URL* need. Deployments that want an allow-list should send a `Content-Security-Policy` header with a narrower `connect-src`; the browser enforces the intersection of the header and the meta policy.
- `style-src 'unsafe-inline'`, `font-src data:` and `worker-src blob:` are what Monaco needs (injected styles, an embedded icon font, blob-bootstrapped workers). None of these permits script execution.
- `frame-ancestors` cannot be set from a meta tag; add it in the server header if clickjacking is a concern.

Verified in headless Edge: the app loads, renders Monaco and a Graphviz diagram with zero policy violations; a probe page confirmed `eval` is refused and WebAssembly compiles only with `'wasm-unsafe-eval'` present.

## Data cannot execute

All rendering of data-derived text is by `textContent` or escaped interpolation:

- Graphviz node ids and labels are DOT-quoted; no `URL=`/`href=` attributes are emitted, so the SVG contains no links. Node clicks are handled from the node's `<title>` (XML-escaped by Graphviz). Regression tests in [graph-generator.test.ts](src/services/graph-generator.test.ts) feed percent-encoded, quote-closing and attribute-injecting payloads through the generator.
- The `innerHTML` templates in [GraphVisualization.tsx](src/components/graph/GraphVisualization.tsx) pass DOT text, Graphviz text output and error strings through [escapeHtml](src/utils/html.ts).
- The reasoner's results window fills data, contradictions included, via `textContent` only ([reasoner.ts](src/services/reasoner.ts)).
- SPARQL results and the SHACL report are React-rendered.

## Dependencies

`package.json` lists only what the source imports (verified by scanning for import specifiers). `npm audit` lists two vulnerable packages, as of 8 December 2026, and both are the one thing that ships: DOMPurify 3.4.15, as vendored inside `monaco-editor`'s own bundle (`dist/monaco/vs/editor-*.js`), and `monaco-editor` itself, for that copy. Seven advisories are against it:

- one high and one moderate: `SAFE_FOR_TEMPLATES` output whose template expressions reassemble when it is parsed again;
- one low: `SAFE_FOR_TEMPLATES` in attached shadow roots, with DOM output;
- three low: `IN_PLACE` with hooks;
- one low: the SMIL guard under `PARSER_MEDIA_TYPE: application/xhtml+xml`.

Monaco calls DOMPurify with none of those options. Its `domSanitize.js` sets neither `SAFE_FOR_TEMPLATES`, `IN_PLACE` nor `PARSER_MEDIA_TYPE`: it passes `RETURN_DOM_FRAGMENT` or `RETURN_TRUSTED_TYPE`, and returns a DOM fragment or trusted HTML through its own hooks (checked again in 0.57.0). The only markdown Monaco sanitises here is the app's own static completion text.

Only a Monaco release can move that copy: Monaco vendors it rather than importing the package, so an npm override would change nothing that ships. `monaco-editor` 0.58.0 (November 2026) carries DOMPurify 3.4.17, which every one of the seven still includes (the high one needs 3.5.0), so it is not taken for this; npm's audit names it as the fix, but auditing 0.58.0 on its own reports the same two packages. 0.57.0 did move the copy once, from 0.56.0's 3.4.8, which cleared four earlier advisories.

Development-only advisories are resolved within their ranges rather than accepted. In 2.6.0, `npm audit fix` cleared the eslint and typescript-eslint chain (a denial of service in `minimatch` on crafted glob patterns, now fixed in range by typescript-eslint 8.75) and `cross-spawn` (command injection on Windows when spawning batch files, through eslint), and removing the JavaScript RDF libraries took 42 packages out of the tree. None of these was ever in `dist/`, which is checked by grepping it rather than assumed. vitest and zod, which also had advisories, were resolved within their ranges with npm 11's `audit fix`; npm 10's fails inside npm itself on this tree. Earlier transitive advisories that were build-time only (eslint's `brace-expansion`, Vite's `source-map-js`) or absent from the browser bundle (the Node HTTP client behind the JSON-LD serialiser's `undici`) were resolved, not accepted.

Inference is bounded. SHACL-AF rules run inside the WebAssembly engine on a copy of the parsed data; the text in the tab is not changed. *rules, iterated* stops after ten rounds, and a rule set that keeps producing new terms stops with an error rather than running until memory is exhausted. A hostile shapes graph can still make a single validation slow, as a hostile SPARQL query can; neither can reach outside the page.

OWL 2 RL reasoning runs in the same engine, into a graph of its own, and is bounded the same way: a closure larger than ten million new triples is refused and writes nothing. The JavaScript reasoner it replaced, `hylar-core`, evaluated rule comparison operators with `eval`; it is gone.

## How to verify

```sh
npm audit                                   # dependency advisories
npm run build
grep -l "prefix.cc" dist/assets/*.js        # nothing should match
grep -ohE "https?://[a-z0-9.-]+\.[a-z]{2,}" dist/assets/*.js | sort | uniq -c | sort -rn
                                            # hostnames in the bundle: identifiers and comments, not fetch targets
grep -c "Content-Security-Policy" dist/index.html
npx vitest run                              # includes the injection regression tests
npx vitest run src/services/semops-engine.containment.test.ts
                                            # the engine: no network, no telemetry, nothing fetched
```

When upgrading `semops-wasm`, a failure in the containment test means the engine can now do something it could not before. Read the new import's glue, or the new crate's purpose, before widening the reviewed set.

For a runtime check, serve `dist/` (`npm run preview`) and load it in a browser with the console open: any policy violation appears as a "Refused to …" message. In headless Edge or Chrome, `--enable-logging=stderr --log-level=0 --dump-dom <url>` captures the same messages.

## Reporting

Report a security concern by opening an issue on the repository, or privately to the maintainer if it is exploitable before a fix is public.
