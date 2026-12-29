import { useState, useEffect, useRef } from 'react';
import { saveAs } from 'file-saver';
import { useAppContext } from '@/store/AppProvider';
import { RDFParser } from '@/services/rdf-parser';
import { validateWithShapes } from '@/services/shacl-validator';
import {
  flattenPlan,
  formatRows,
  formatSeconds,
  generatePlanDot,
  isCollapsePoint,
  parseQueryPlan,
} from '@/services/query-plan';
import {
  algebraTree,
  formatSse,
  generateAlgebraDot,
  highlightSse,
  parseSse,
  queryPrefixes,
} from '@/services/query-algebra';
import { SHACL_INFERENCE_MODES, type ShaclInference } from '@/types';

/** What the Inference dropdown offers, and what each choice means. */
const INFERENCE_LABEL: Record<ShaclInference, string> = {
  none: 'none',
  rdfs: 'RDFS',
  rules: 'rules',
  'rules-iterated': 'rules, iterated',
}
const INFERENCE_HINT: Record<ShaclInference, string> = {
  none: 'Validate the data as it stands (SHACL as specified)',
  rdfs: 'Validate the RDFS closure of the data: subclass, subproperty, domain and range are followed first',
  rules: 'Run the SHACL-AF rules (sh:rule) in the shapes once, then validate data plus inferences',
  'rules-iterated': 'Run the SHACL-AF rules repeatedly until nothing new is inferred (at most 10 rounds), then validate',
}
import { useSparqlEngine } from './useSparqlEngine';
import MonacoEditorComponent from '@/components/editor/MonacoEditorComponent';

import { SparqlUtils } from '@/utils/sparql-utils';
import { formatResultTerm, resultTermLexical } from '@/utils/sparql-results';
import './SPARQLPanel.css';




function SPARQLPanel() {
  const { state, dispatch } = useAppContext()
  const { sparql, shacl, editor, queryPlan, queryAlgebra } = state
  const [showResults, setShowResults] = useState(false)
  const [showExportDialog, setShowExportDialog] = useState(false)
  // Set when the last graph result was opened as an editor tab, so the
  // results pane can point at the tab instead of repeating the Turtle.
  const [resultTab, setResultTab] = useState<{ title: string; triples: number } | null>(null)
  const splitContainerRef = useRef<HTMLDivElement>(null)
  const splitInstanceRef = useRef<any>(null)

  const handleQueryChange = (value: string) => {
    dispatch({ type: 'SET_SPARQL_QUERY', payload: value })
  }

  useEffect(() => {
    const initSplit = async () => {
      if (showResults && splitContainerRef.current) {
        try {
          const Split = (await import('split.js')).default
          
          // Clean up previous instance if exists
          if (splitInstanceRef.current) {
            splitInstanceRef.current.destroy()
          }

          // Ensure elements exist
          const editorEl = splitContainerRef.current.querySelector('.sparql-editor-container')
          const resultsEl = splitContainerRef.current.querySelector('.sparql-results-container')

          if (editorEl && resultsEl) {
            splitInstanceRef.current = Split(['.sparql-editor-container', '.sparql-results-container'], {
              sizes: [40, 60],
              minSize: [100, 100],
              gutterSize: 8,
              cursor: 'row-resize',
              direction: 'vertical',
            })
          }
        } catch (error) {
          console.warn('Split.js not available for SPARQLPanel', error)
        }
      } else if (!showResults && splitInstanceRef.current) {
        splitInstanceRef.current.destroy()
        splitInstanceRef.current = null
      }
    }

    // Small timeout to allow DOM to update
    const timer = setTimeout(initSplit, 100)
    return () => clearTimeout(timer)
  }, [showResults])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (splitInstanceRef.current) {
        splitInstanceRef.current.destroy()
      }
    }
  }, [])

  const { executeQuery, explainQuery, algebraOf } = useSparqlEngine();

  /**
   * Explain the query: run it, and show the plan the engine measured instead
   * of the rows. The plan goes to the diagram pane as a tree of operators and
   * to the results pane as a table.
   *
   * It is as expensive as executing, because the statistics are gathered as
   * rows flow through the operators -- hence the warning on the button.
   */
  const handleExplainQuery = async () => {
    if (!sparql.query.trim()) return
    try {
      dispatch({ type: 'SET_QUERY_PLAN_EXPLAINING', payload: true })
      dispatch({ type: 'SET_QUERY_PLAN_ERROR', payload: undefined })
      dispatch({ type: 'SET_SPARQL_ERROR', payload: undefined })
      dispatch({ type: 'SET_SHACL_REPORT', payload: undefined })

      const parser = new RDFParser()
      if (!editor.content.trim()) throw new Error('No RDF content in editor to query')
      const parsed = await parser.parseRDF(editor.content, editor.language)
      if (parsed.error) throw new Error(`RDF parsing error: ${parsed.error}`)

      const plan = parseQueryPlan(await explainQuery(sparql.query, parsed.quads))
      dispatch({
        type: 'SET_QUERY_PLAN',
        payload: { plan, dotText: generatePlanDot(plan, state.graph.options.layoutDirection) },
      })
      setShowResults(true)
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      dispatch({ type: 'SET_QUERY_PLAN_ERROR', payload: message })
    } finally {
      dispatch({ type: 'SET_QUERY_PLAN_EXPLAINING', payload: false })
    }
  }

  /**
   * Show the query's algebra: what it means, as SemOps System reads it, drawn in
   * the diagram pane as a tree of operators, and written out in SSE in the
   * results pane. It reads the query text alone, so it needs no data and runs
   * nothing; a query that does not parse says why here.
   */
  const handleShowAlgebra = async () => {
    if (!sparql.query.trim()) return
    try {
      dispatch({ type: 'SET_QUERY_ALGEBRA_ERROR', payload: undefined })
      dispatch({ type: 'SET_SPARQL_ERROR', payload: undefined })
      dispatch({ type: 'SET_SHACL_REPORT', payload: undefined })
      const sse = await algebraOf(sparql.query)
      const tree = algebraTree(parseSse(sse), queryPrefixes(sparql.query))
      dispatch({
        type: 'SET_QUERY_ALGEBRA',
        payload: { sse, dotText: generateAlgebraDot(tree, state.graph.options.layoutDirection) },
      })
      setShowResults(true)
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      dispatch({ type: 'SET_QUERY_ALGEBRA_ERROR', payload: message })
    }
  }

  /**
   * Open a CONSTRUCT / DESCRIBE result as a new editor tab, pre-selecting all
   * its subjects so the diagram pane draws it at once. The Turtle is parsed
   * again here, rather than reusing the engine's quads, so the subject keys
   * are exactly the ones EditorPane will compute when it parses the tab.
   */
  const openResultTab = async (turtle: string, title = `Result ${state.editor.resultCount + 1}`) => {
    const graph = await new RDFParser().parseRDF(turtle, 'turtle')
    if (graph.error || graph.quads.length === 0) return
    dispatch({
      type: 'OPEN_EDITOR_TAB',
      payload: { title, content: turtle, language: 'turtle', selectedSubjects: graph.subjects },
    })
    setResultTab({ title, triples: graph.quads.length })
  }

  // ---- SHACL validation: the active tab against the shapes in another tab ----

  const shapesTab = editor.tabs.find(tab => tab.id === shacl.shapesTabId)
  const shapesIsActive = shapesTab !== undefined && shapesTab.id === editor.activeTabId
  const canValidate = shapesTab !== undefined && !shapesIsActive && !shacl.isValidating
  const validateHint = !shapesTab
    ? 'Choose the tab that holds the shapes first (open one with + if needed)'
    : shapesIsActive
      ? 'Switch to the data tab: the active tab is validated against the shapes'
      : `Validate the active tab against the shapes in "${shapesTab.title}"`

  const handleValidate = async () => {
    if (!shapesTab) return
    try {
      dispatch({ type: 'SET_SHACL_VALIDATING', payload: true })
      dispatch({ type: 'SET_SHACL_ERROR', payload: undefined })
      dispatch({ type: 'SET_SPARQL_ERROR', payload: undefined })

      const data = await new RDFParser().parseRDF(editor.content, editor.language)
      if (data.error) throw new Error(`Data: ${data.error}`)
      if (data.quads.length === 0) throw new Error('The active tab has no RDF to validate')
      const shapes = await new RDFParser().parseRDF(shapesTab.content, shapesTab.language)
      if (shapes.error) throw new Error(`Shapes (${shapesTab.title}): ${shapes.error}`)
      if (shapes.quads.length === 0) throw new Error(`The shapes tab "${shapesTab.title}" has no triples`)

      // Data prefixes win where the two declare the same name differently.
      const report = await validateWithShapes(
        data.quads,
        shapes.quads,
        { ...shapes.prefixes, ...data.prefixes },
        shacl.inference,
      )
      dispatch({ type: 'SET_SHACL_REPORT', payload: report })
      setShowResults(true)
    } catch (error: any) {
      dispatch({ type: 'SET_SHACL_ERROR', payload: error.message || String(error) })
    } finally {
      dispatch({ type: 'SET_SHACL_VALIDATING', payload: false })
    }
  }

  const handleOpenReportTab = () => {
    if (shacl.report) openResultTab(shacl.report.turtle, 'Validation report')
  }

  const handleExportReport = () => {
    if (!shacl.report) return
    saveAs(new Blob([shacl.report.turtle], { type: 'text/turtle' }), 'validation-report.ttl')
  }

  const handleExecuteQuery = async () => {
    if (!sparql.query.trim()) return

    try {
      dispatch({ type: 'SET_SPARQL_EXECUTING', payload: true })
      dispatch({ type: 'SET_SPARQL_ERROR', payload: undefined })
      dispatch({ type: 'SET_SHACL_REPORT', payload: undefined })
      dispatch({ type: 'SET_SHACL_ERROR', payload: undefined })
      setResultTab(null)
      
      // First parse the RDF content from editor
      const parser = new RDFParser()
      const editorContent = state.editor.content
      
      if (!editorContent.trim()) {
        throw new Error('No RDF content in editor to query')
      }
      
      // Parse RDF content
      const parseResult = await parser.parseRDF(editorContent, state.editor.language)
      if (parseResult.error) {
        throw new Error(`RDF parsing error: ${parseResult.error}`)
      }
      
      if (parseResult.quads.length === 0) {
        throw new Error('No RDF quads found in editor content')
      }
      
      console.log('0$$ SPARQL Panel: Parsing complete, quads found:', parseResult.quads.length);

      // The parser already yields RDF/JS quads (SemOps hands terms over as data), so they go to
      // the engine untouched. An earlier version rebuilt each term here through
      // DataFactory, which silently discarded RDF 1.2 term kinds: triple terms
      // (termType 'Quad') fell into the blank-node branch and became anonymous
      // nodes, and directional literals lost their direction and datatype.
      const n3Quads = parseResult.quads

      // Execute SPARQL query
      const queryResult = await executeQuery(sparql.query, n3Quads, parseResult.prefixes) as any;
      
      if (queryResult) {
        // Handle ASK queries special behavior
        if (queryResult.booleanResult !== undefined) {
            console.log(queryResult.booleanResult)
            alert(queryResult.booleanResult)
            
            // Wrap in table structure for display if not already
            if (!queryResult.head) {
                const askResult = {
                    head: { vars: ['Result'] },
                    results: {
                        bindings: [{
                            Result: { type: 'literal' as const, value: queryResult.booleanResult.toString() }
                        }]
                    },
                    booleanResult: queryResult.booleanResult
                }
                dispatch({ type: 'SET_SPARQL_RESULTS', payload: askResult })
            } else {
                dispatch({ type: 'SET_SPARQL_RESULTS', payload: queryResult })
            }
        } else {
            // Handle SELECT (results) and CONSTRUCT (rdfResult)
            dispatch({ type: 'SET_SPARQL_RESULTS', payload: queryResult })
            if (queryResult.rdfResult && sparql.openResultsInTab) {
                await openResultTab(queryResult.rdfResult)
            }
        }
        
        setShowResults(true)
      }
      
    } catch (error: any) {
      console.error('SPARQL query error:', error)
      dispatch({ type: 'SET_SPARQL_ERROR', payload: error.message || String(error) })
    } finally {
      dispatch({ type: 'SET_SPARQL_EXECUTING', payload: false })
    }
  }

  const handleAddPrefixes = () => {
    // Use prefixes from the current RDF content if available
    const customPrefixes = state.rdf.prefixes
    const prefixQuery = SparqlUtils.generateCommonPrefixes(customPrefixes) + sparql.query

    dispatch({ type: 'SET_SPARQL_QUERY', payload: prefixQuery })
  }

  const handleClearResults = () => {
    setShowResults(false)
    setResultTab(null)
    dispatch({ type: 'SET_SPARQL_RESULTS', payload: undefined })
    dispatch({ type: 'SET_SPARQL_ERROR', payload: undefined })
    dispatch({ type: 'SET_SHACL_REPORT', payload: undefined })
    dispatch({ type: 'SET_SHACL_ERROR', payload: undefined })
    // Dropping the plan restores the data diagram, which was never overwritten.
    dispatch({ type: 'SET_QUERY_PLAN', payload: undefined })
    dispatch({ type: 'SET_QUERY_PLAN_ERROR', payload: undefined })
    dispatch({ type: 'SET_QUERY_ALGEBRA', payload: undefined })
    dispatch({ type: 'SET_QUERY_ALGEBRA_ERROR', payload: undefined })
  }

  const handleExportQuery = () => {
    if (!sparql.query.trim()) return;
    const blob = new Blob([sparql.query], { type: 'application/sparql-query' });
    saveAs(blob, 'query.sparql');
  };

  const handleExportResultsClick = () => {
    if (!sparql.results) return;
    
    // If RDF result (CONSTRUCT/DESCRIBE), export as Turtle immediately
    if (sparql.results.rdfResult) {
        const blob = new Blob([sparql.results.rdfResult], { type: 'text/turtle' });
        saveAs(blob, 'results.ttl');
        return;
    }

    // For SELECT/ASK, show dialog
    setShowExportDialog(true);
  };

  const handleExportConfirm = (format: 'json' | 'csv') => {
    if (!sparql.results) return;
    
    const { head, results, booleanResult } = sparql.results;

    if (format === 'json') {
        // Export as SPARQL JSON Results
        const jsonStr = JSON.stringify(sparql.results, null, 2);
        const blob = new Blob([jsonStr], { type: 'application/json' });
        saveAs(blob, 'results.json');
    } else if (format === 'csv') {
        if (booleanResult !== undefined) {
            // ASK result in CSV?
            const csv = `result\n${booleanResult}`;
            const blob = new Blob([csv], { type: 'text/csv' });
            saveAs(blob, 'results.csv');
        } else if (head && results) {
            // SELECT result
            const vars = head.vars || [];
            const headerRow = vars.join(',');
            const dataRows = results.bindings.map((binding: any) => {
                return vars.map((v: string) => {
                    const val = binding[v];
                    if (!val) return '';
                    // Escape quotes if needed, simple implementation
                    let strVal = resultTermLexical(val);
                    if (strVal.includes(',') || strVal.includes('"') || strVal.includes('\n')) {
                        strVal = `"${strVal.replace(/"/g, '""')}"`;
                    }
                    return strVal;
                }).join(',');
            });
            
            const csv = [headerRow, ...dataRows].join('\n');
            const blob = new Blob([csv], { type: 'text/csv' });
            saveAs(blob, 'results.csv');
        }
    }
    setShowExportDialog(false);
  };

  const renderExportDialog = () => {
    if (!showExportDialog) return null;

    return (
        <div className="export-dialog-overlay">
            <div className="export-dialog">
                <h4>Export Results</h4>
                <p>Select format:</p>
                <div className="export-options">
                    <button onClick={() => handleExportConfirm('csv')}>CSV</button>
                    <button onClick={() => handleExportConfirm('json')}>JSON</button>
                </div>
                <button className="cancel-btn" onClick={() => setShowExportDialog(false)}>Cancel</button>
            </div>
        </div>
    );
  };

  const renderShaclReport = () => {
    const report = shacl.report
    if (!report || !showResults) return null
    const short = (iri: string) => RDFParser.shrinkIRI(iri, report.prefixes)
    // A path expression carries its IRIs in angle brackets; a plain path is a bare IRI.
    const shortPath = (path: string | null) =>
      path === null ? '' : path.includes('<') ? path.replace(/<([^>]+)>/g, (_, iri) => short(iri)) : short(path)
    // "<shape IRI> › property N" for a nested property shape.
    const shortShape = (shape: string | null) =>
      shape === null ? '' : shape.replace(/^(\S+)/, iri => short(iri))
    const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
    const { Violation, Warning, Info } = report.counts

    return (
      <div className="sparql-results-container">
        <div className="sparql-results">
          <div className="results-header">
            <h4>
              <span className={`shacl-verdict ${report.conforms ? 'conforms' : 'fails'}`}>
                {report.conforms ? '✓ Conforms' : '✗ Does not conform'}
              </span>
              {' '}· {plural(Violation, 'violation')}, {plural(Warning, 'warning')}, {Info} info
              {' '}· {plural(report.shapeCount, 'shape')}
              {report.inference !== 'none' && (
                <span className="shacl-inference" title={INFERENCE_HINT[report.inference]}>
                  {' '}· {INFERENCE_LABEL[report.inference]}
                </span>
              )}
            </h4>
            <div className="results-actions">
              <button onClick={handleOpenReportTab} disabled={report.results.length === 0} title="Open the SHACL validation report graph as a new editor tab">
                Report as tab
              </button>
              <button onClick={handleExportReport} title="Save the validation report graph as Turtle">Export report</button>
              <button onClick={handleClearResults} className="clear-btn">Clear</button>
            </div>
          </div>
          <div className="results-table-container">
            {report.results.length === 0 ? (
              <p className="results-note">Every shape is satisfied.</p>
            ) : (
              <table className="results-table shacl-table">
                <thead>
                  <tr>
                    <th>Severity</th>
                    <th>Focus node</th>
                    <th>Path</th>
                    <th>Value</th>
                    <th>Message</th>
                    <th>Shape</th>
                  </tr>
                </thead>
                <tbody>
                  {report.results.map((r, index) => (
                    <tr key={index} className={`shacl-${r.severity.toLowerCase()}`}>
                      <td className="shacl-severity">{r.severity}</td>
                      {/* A blank node's label is the engine's, not the document's,
                          so the cell says what the thing is and keeps the label on
                          hover for matching against the report graph. */}
                      <td title={r.focusNode}>
                        {r.focusIsBlank ? <em className="shacl-anon">a blank node</em> : short(r.focusNode)}
                      </td>
                      <td title={r.path ?? ''}>{shortPath(r.path)}</td>
                      <td>{r.value ?? ''}</td>
                      <td>{r.message}</td>
                      <td title={r.sourceShape ?? ''}>{shortShape(r.sourceShape)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    )
  }

  const renderQueryPlan = () => {
    const plan = queryPlan.plan
    if (!plan || !showResults) return null
    const rows = flattenPlan(plan.root)
    const collapse = rows.find(({ node }) => isCollapsePoint(node))

    return (
      <div className="sparql-results-container">
        <div className="sparql-results">
          <div className="results-header">
            <h4>
              Query plan · {formatRows(plan.rows)} · planned in {formatSeconds(plan.planningSeconds)},
              {' '}ran in {formatSeconds(plan.runSeconds)} · {plan.nodeCount} operators
            </h4>
            <div className="results-actions">
              <button
                onClick={() => {
                  const blob = new Blob([JSON.stringify(plan, null, 2)], { type: 'application/json' })
                  saveAs(blob, 'query-plan.json')
                }}
                title="Save the plan, with its statistics, as JSON"
              >
                Export plan
              </button>
              <button onClick={handleClearResults} className="clear-btn">Clear</button>
            </div>
          </div>
          <div className="results-table-container">
            {collapse && (
              <p className="plan-note">
                Rows ran out at <strong>{collapse.node.kind}</strong>
                {collapse.node.detail ? <> ({collapse.node.detail})</> : null}: its inputs produced rows and it
                produced none. That is where the query stopped having an answer.
              </p>
            )}
            <table className="results-table plan-table">
              <thead>
                <tr>
                  <th>Operator</th>
                  <th className="plan-number">Rows</th>
                  <th className="plan-number">Time</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ node, depth }) => (
                  <tr key={node.id} className={isCollapsePoint(node) ? 'plan-collapse' : undefined}>
                    <td>
                      {/* Indentation is the tree: depth as padding, not as glyphs. */}
                      <span style={{ paddingLeft: `${depth * 14}px` }}>
                        <strong>{node.kind}</strong>
                        {node.detail ? <span className="plan-detail"> {node.detail}</span> : null}
                      </span>
                    </td>
                    <td className="plan-number">{node.rows.toLocaleString('en-GB')}</td>
                    <td className="plan-number">{formatSeconds(node.seconds)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    )
  }

  const renderQueryAlgebra = () => {
    if (!queryAlgebra.sse || !showResults) return null
    let text = queryAlgebra.sse
    try {
      text = formatSse(parseSse(queryAlgebra.sse), queryPrefixes(sparql.query))
    } catch {
      // Shown as the engine wrote it, should it ever write something this cannot lay out.
    }
    return (
      <div className="sparql-results-container">
        <div className="sparql-results">
          <div className="results-header">
            <h4>Query algebra · SSE · drawn in the diagram pane</h4>
            <div className="results-actions">
              <button
                onClick={() => void navigator.clipboard?.writeText(queryAlgebra.sse)}
                title="Copy the algebra as SemOps System writes it, on one line, with full IRIs"
              >
                Copy SSE
              </button>
              <button onClick={handleClearResults} className="clear-btn">Clear</button>
            </div>
          </div>
          <div className="results-table-container">
            <pre className="sse-text">
              {highlightSse(text).map((token, i) => (
                <span key={i} className={`sse-${token.kind}`}>{token.text}</span>
              ))}
            </pre>
          </div>
        </div>
      </div>
    )
  }

  const renderResults = () => {
    if (queryAlgebra.sse) return renderQueryAlgebra()
    if (queryPlan.plan) return renderQueryPlan()
    if (shacl.report) return renderShaclReport()
    if (!sparql.results || !showResults) return null

    // Handle serialized RDF result (CONSTRUCT/DESCRIBE)
    if (sparql.results.rdfResult !== undefined) {
        const { rdfResult } = sparql.results
        return (
            <div className="sparql-results-container">
              <div className="sparql-results">
                  <div className="results-header">
                      <h4>Query Results (RDF Graph)</h4>
                      <button onClick={handleClearResults} className="clear-btn">Clear</button>
                  </div>
                  <div className="results-table-container">
                      {resultTab ? (
                          <p className="results-note">
                              Graph of {resultTab.triples} triples opened in editor tab
                              {' '}<strong>{resultTab.title}</strong>; its subjects are selected in the diagram.
                          </p>
                      ) : rdfResult === '' ? (
                          <p className="results-note">Empty graph: the query matched nothing.</p>
                      ) : (
                          <pre style={{ padding: '10px', whiteSpace: 'pre-wrap', fontFamily: 'monospace' }}>
                              {rdfResult}
                          </pre>
                      )}
                  </div>
              </div>
            </div>
        )
    }

    const { head, results } = sparql.results
    
    if (!results || !results.bindings) {
        return <div className="sparql-results-container"><div className="sparql-results"><div className="sparql-error">Invalid result format</div></div></div>
    }

    const vars = head?.vars || []
    
    return (
      <div className="sparql-results-container">
        <div className="sparql-results">
          <div className="results-header">
            <h4>Query Results ({results.bindings.length} rows)</h4>
            <button onClick={handleClearResults} className="clear-btn">Clear</button>
          </div>
          
          <div className="results-table-container">
            <table className="results-table">
              <thead>
                <tr>
                  {vars.map((variable: string) => (
                    <th key={variable}>{variable}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {results.bindings.map((binding: any, index: number) => (
                  <tr key={index}>
                    {vars.map((variable: string) => {
                      // keys are normalized in useSparqlEngine to match vars
                      const value = binding[variable];
                      
                      return (
                        <td key={variable} className={`cell-${value?.type || 'empty'}`}>
                          {formatResultTerm(value)}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="sparql-panel">
      <div className="sparql-header">
        <h3>SPARQL &amp; SHACL</h3>
        <div className="sparql-controls">
          <button onClick={handleAddPrefixes} disabled={sparql.isExecuting}>
            Add Prefixes
          </button>
          <button
            onClick={handleExecuteQuery}
            disabled={sparql.isExecuting || !sparql.query.trim()}
            className="execute-btn"
          >
            {sparql.isExecuting ? 'Executing...' : 'Execute Query'}
          </button>
          <button
            onClick={handleExplainQuery}
            disabled={queryPlan.isExplaining || sparql.isExecuting || !sparql.query.trim()}
            className="explain-btn"
            title="Show the query plan with the row count and time at each step, drawn in the diagram pane. This runs the query: the statistics are measured, not predicted, so it costs as much as executing it."
          >
            {queryPlan.isExplaining ? 'Explaining…' : 'Explain'}
          </button>
          <button
            onClick={handleShowAlgebra}
            disabled={!sparql.query.trim()}
            className="algebra-btn"
            title="Show what the query means, as SemOps System reads it: its algebra, drawn in the diagram pane and written in SSE, the notation Jena introduced. It reads the query alone and runs nothing."
          >
            Algebra
          </button>
          <button onClick={handleClearResults}>
            Clear Results
          </button>
          <button onClick={handleExportQuery} disabled={!sparql.query.trim()}>
            Export Query
          </button>
          <button onClick={handleExportResultsClick} disabled={!sparql.results}>
            Export Results
          </button>
          <label
            className="sparql-option"
            title="When a CONSTRUCT or DESCRIBE query returns a graph, open it in a new editor tab where it can be edited, queried and diagrammed"
          >
            <input
              type="checkbox"
              checked={sparql.openResultsInTab}
              onChange={e => dispatch({ type: 'SET_SPARQL_OPEN_RESULTS_IN_TAB', payload: e.target.checked })}
            />
            Graph results to tab
          </label>
          <span className="sparql-divider" aria-hidden="true" />
          <label className="sparql-option" title="The tab holding the SHACL shapes to validate the active tab against">
            Shapes:
            <select
              value={shacl.shapesTabId ?? ''}
              onChange={e => dispatch({ type: 'SET_SHACL_SHAPES_TAB', payload: e.target.value || undefined })}
            >
              <option value="">{editor.tabs.length > 1 ? 'choose a tab…' : 'open shapes in a new tab (+)'}</option>
              {editor.tabs.map(tab => (
                <option key={tab.id} value={tab.id}>{tab.title}</option>
              ))}
            </select>
          </label>
          <label className="sparql-option" title={INFERENCE_HINT[shacl.inference]}>
            Inference:
            <select
              value={shacl.inference}
              onChange={e => dispatch({ type: 'SET_SHACL_INFERENCE', payload: e.target.value as ShaclInference })}
            >
              {SHACL_INFERENCE_MODES.map(mode => (
                <option key={mode} value={mode} title={INFERENCE_HINT[mode]}>{INFERENCE_LABEL[mode]}</option>
              ))}
            </select>
          </label>
          <button onClick={handleValidate} disabled={!canValidate} className="validate-btn" title={validateHint}>
            {shacl.isValidating ? 'Validating…' : 'Validate'}
          </button>
        </div>
      </div>
      
      <div className="sparql-content" ref={splitContainerRef}>
        {renderExportDialog()}
        <div className={`sparql-editor-container ${showResults ? 'split-view' : ''}`}>
          <MonacoEditorComponent
            value={sparql.query}
            onChange={handleQueryChange}
            language="sparql"
            theme={state.editor.theme}
            fontSize={state.editor.fontSize}
          />
        </div>
        
        {sparql.error && (
          <div className="sparql-error">
            <strong>Error:</strong> {sparql.error}
          </div>
        )}
        {shacl.error && (
          <div className="sparql-error">
            <strong>Validation error:</strong> {shacl.error}
          </div>
        )}
        {queryPlan.error && (
          <div className="sparql-error">
            <strong>Explain error:</strong> {queryPlan.error}
          </div>
        )}
        {queryAlgebra.error && (
          <div className="sparql-error">
            <strong>Algebra error:</strong> {queryAlgebra.error}
          </div>
        )}
        
        {renderResults()}
      </div>
    </div>
  )
}

export default SPARQLPanel
