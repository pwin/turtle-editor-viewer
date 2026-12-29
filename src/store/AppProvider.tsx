import React, { createContext, useContext, useReducer, ReactNode } from 'react'
import type { AppState, EditorLanguage, EditorTheme, QueryPlan, ShaclInference, ShaclReport } from '@/types'
import {
  SOURCE_TAB_ID,
  activateTab,
  closeTab,
  createSourceTab,
  openTab,
  updateActiveTab,
  type OpenTabPayload,
} from './editor-tabs'
import { SAMPLE_CONTENT } from './sample-content'

// Initial state
const initialState: AppState = {
  editor: {
    content: SAMPLE_CONTENT,
    language: 'turtle',
    theme: 'dark',
    fontSize: 12,
    isLoading: false,
    tabs: [createSourceTab(SAMPLE_CONTENT, 'turtle')],
    activeTabId: SOURCE_TAB_ID,
    resultCount: 0,
  },
  graph: {
    dotText: '',
    svgOutput: '',
    options: {
      engine: 'dot',
      format: 'svg',
      layoutDirection: 'LR',
      showPrefixes: false,
      hideTypes: false,
      hideAnnotations: false,
      showSubjects: true,
      rawOutput: false,
      sortSubjects: false,
      showLabels: true,
      showNodeLabels: true,
      showPredicateLabels: true,
      linkTripleTerms: false,
      literalsInNode: false,
    },
    isGenerating: false,
    error: null,
  },
  rdf: {
    quads: [],
    subjects: [],
    prefixes: {},
    selectedSubjects: [],
    labels: {},
  },
  sparql: {
    query: 'select * {?s ?p ?o}',
    results: undefined,
    isExecuting: false,
    error: undefined,
    openResultsInTab: true,
  },
  shacl: {
    shapesTabId: undefined,
    inference: 'none',
    report: undefined,
    isValidating: false,
    error: undefined,
  },
  queryPlan: {
    plan: undefined,
    dotText: '',
    isExplaining: false,
    error: undefined,
  },
  queryAlgebra: {
    sse: '',
    dotText: '',
    error: undefined,
  },
}

// Action types
type AppAction =
  | { type: 'SET_EDITOR_CONTENT'; payload: string }
  | { type: 'SET_EDITOR_LANGUAGE'; payload: EditorLanguage }
  | { type: 'OPEN_EDITOR_TAB'; payload: OpenTabPayload }
  | { type: 'ACTIVATE_EDITOR_TAB'; payload: string }
  | { type: 'CLOSE_EDITOR_TAB'; payload: string }
  | { type: 'RENAME_EDITOR_TAB'; payload: string }
  | { type: 'SET_EDITOR_THEME'; payload: EditorTheme }
  | { type: 'SET_EDITOR_FONT_SIZE'; payload: number }
  | { type: 'SET_EDITOR_LOADING'; payload: boolean }
  | { type: 'SET_GRAPH_DOT_TEXT'; payload: string }
  | { type: 'SET_GRAPH_SVG_OUTPUT'; payload: string }
  | { type: 'SET_GRAPH_GENERATING'; payload: boolean }
  | { type: 'SET_GRAPH_ERROR'; payload: string | null }
  | { type: 'SET_GRAPH_OPTIONS'; payload: Partial<AppState['graph']['options']> }
  | { type: 'SET_RDF_QUADS'; payload: AppState['rdf']['quads'] }
  | { type: 'SET_RDF_SUBJECTS'; payload: string[] }
  | { type: 'SET_RDF_PREFIXES'; payload: Record<string, string> }
  | { type: 'SET_RDF_LABELS'; payload: Record<string, string> }
  | { type: 'SET_SELECTED_SUBJECTS'; payload: string[] }
  | { type: 'SET_SPARQL_QUERY'; payload: string }
  | { type: 'SET_SPARQL_RESULTS'; payload: any }
  | { type: 'SET_SPARQL_EXECUTING'; payload: boolean }
  | { type: 'SET_SPARQL_ERROR'; payload: string | undefined }
  | { type: 'SET_SPARQL_OPEN_RESULTS_IN_TAB'; payload: boolean }
  | { type: 'SET_SHACL_SHAPES_TAB'; payload: string | undefined }
  | { type: 'SET_SHACL_INFERENCE'; payload: ShaclInference }
  | { type: 'SET_SHACL_REPORT'; payload: ShaclReport | undefined }
  | { type: 'SET_SHACL_VALIDATING'; payload: boolean }
  | { type: 'SET_SHACL_ERROR'; payload: string | undefined }
  | { type: 'SET_QUERY_PLAN'; payload: { plan: QueryPlan; dotText: string } | undefined }
  | { type: 'SET_QUERY_PLAN_EXPLAINING'; payload: boolean }
  | { type: 'SET_QUERY_PLAN_ERROR'; payload: string | undefined }
  | { type: 'SET_QUERY_ALGEBRA'; payload: { sse: string; dotText: string } | undefined }
  | { type: 'SET_QUERY_ALGEBRA_ERROR'; payload: string | undefined }
  | { type: 'RESET_APP' }

// Reducer
export function appReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    // The document lives on the active tab; these write through to it and
    // the tab helpers refresh editor.content / editor.language to match.
    case 'SET_EDITOR_CONTENT':
      return updateActiveTab(state, { content: action.payload })
    case 'SET_EDITOR_LANGUAGE':
      return updateActiveTab(state, { language: action.payload })
    case 'RENAME_EDITOR_TAB':
      return updateActiveTab(state, { title: action.payload })
    case 'OPEN_EDITOR_TAB':
      return openTab(state, action.payload)
    case 'ACTIVATE_EDITOR_TAB':
      return activateTab(state, action.payload)
    case 'CLOSE_EDITOR_TAB': {
      const next = closeTab(state, action.payload)
      // The shapes choice cannot outlive its tab.
      const shapesTabOpen = next.editor.tabs.some(tab => tab.id === next.shacl.shapesTabId)
      return shapesTabOpen ? next : { ...next, shacl: { ...next.shacl, shapesTabId: undefined } }
    }
    case 'SET_EDITOR_THEME':
      return { ...state, editor: { ...state.editor, theme: action.payload } }
    case 'SET_EDITOR_FONT_SIZE':
      return { ...state, editor: { ...state.editor, fontSize: action.payload } }
    case 'SET_EDITOR_LOADING':
      return { ...state, editor: { ...state.editor, isLoading: action.payload } }
    case 'SET_GRAPH_DOT_TEXT':
      return { ...state, graph: { ...state.graph, dotText: action.payload } }
    case 'SET_GRAPH_SVG_OUTPUT':
      return { ...state, graph: { ...state.graph, svgOutput: action.payload } }
    case 'SET_GRAPH_GENERATING':
      return { ...state, graph: { ...state.graph, isGenerating: action.payload } }
    case 'SET_GRAPH_ERROR':
      return { ...state, graph: { ...state.graph, error: action.payload } }
    case 'SET_GRAPH_OPTIONS':
      return {
        ...state,
        graph: {
          ...state.graph,
          options: { ...state.graph.options, ...action.payload }
        }
      }
    case 'SET_RDF_QUADS':
      return { ...state, rdf: { ...state.rdf, quads: action.payload } }
    case 'SET_RDF_SUBJECTS':
      return { ...state, rdf: { ...state.rdf, subjects: action.payload } }
    case 'SET_RDF_PREFIXES':
      return { ...state, rdf: { ...state.rdf, prefixes: action.payload } }
    case 'SET_RDF_LABELS':
      return { ...state, rdf: { ...state.rdf, labels: action.payload } }
    case 'SET_SELECTED_SUBJECTS':
      // Per tab as well, so a tab's diagram comes back when the tab does.
      return updateActiveTab(state, { selectedSubjects: action.payload })
    case 'SET_SPARQL_QUERY':
      return { ...state, sparql: { ...state.sparql, query: action.payload } }
    case 'SET_SPARQL_RESULTS':
      return { ...state, sparql: { ...state.sparql, results: action.payload } }
    case 'SET_SPARQL_EXECUTING':
      return { ...state, sparql: { ...state.sparql, isExecuting: action.payload } }
    case 'SET_SPARQL_ERROR':
      return { ...state, sparql: { ...state.sparql, error: action.payload } }
    case 'SET_SPARQL_OPEN_RESULTS_IN_TAB':
      return { ...state, sparql: { ...state.sparql, openResultsInTab: action.payload } }
    case 'SET_SHACL_SHAPES_TAB':
      return { ...state, shacl: { ...state.shacl, shapesTabId: action.payload } }
    case 'SET_SHACL_INFERENCE':
      return { ...state, shacl: { ...state.shacl, inference: action.payload } }
    case 'SET_SHACL_REPORT':
      return { ...state, shacl: { ...state.shacl, report: action.payload } }
    case 'SET_SHACL_VALIDATING':
      return { ...state, shacl: { ...state.shacl, isValidating: action.payload } }
    case 'SET_SHACL_ERROR':
      return { ...state, shacl: { ...state.shacl, error: action.payload } }
    case 'SET_QUERY_PLAN':
      // The plan's DOT lives beside the data's rather than replacing it, so
      // clearing the plan brings the data diagram back without regenerating it.
      return {
        ...state,
        queryPlan: {
          ...state.queryPlan,
          plan: action.payload?.plan,
          dotText: action.payload?.dotText ?? '',
          error: action.payload ? undefined : state.queryPlan.error,
        },
        // One diagram of the query at a time: a plan replaces an algebra shown before it.
        queryAlgebra: action.payload ? { sse: '', dotText: '', error: undefined } : state.queryAlgebra,
      }
    case 'SET_QUERY_PLAN_EXPLAINING':
      return { ...state, queryPlan: { ...state.queryPlan, isExplaining: action.payload } }
    case 'SET_QUERY_PLAN_ERROR':
      return { ...state, queryPlan: { ...state.queryPlan, error: action.payload } }
    case 'SET_QUERY_ALGEBRA':
      return {
        ...state,
        queryAlgebra: {
          sse: action.payload?.sse ?? '',
          dotText: action.payload?.dotText ?? '',
          error: action.payload ? undefined : state.queryAlgebra.error,
        },
        // And an algebra replaces a plan.
        queryPlan: action.payload ? { ...state.queryPlan, plan: undefined, dotText: '', error: undefined } : state.queryPlan,
      }
    case 'SET_QUERY_ALGEBRA_ERROR':
      return { ...state, queryAlgebra: { ...state.queryAlgebra, error: action.payload } }
    case 'RESET_APP':
      return initialState
    default:
      return state
  }
}

// Context
interface AppContextType {
  state: AppState
  dispatch: React.Dispatch<AppAction>
}

const AppContext = createContext<AppContextType | null>(null)

// Provider component
interface AppProviderProps {
  children: ReactNode
}

export function AppProvider({ children }: AppProviderProps) {
  const [state, dispatch] = useReducer(appReducer, initialState)

  return (
    <AppContext.Provider value={{ state, dispatch }}>
      {children}
    </AppContext.Provider>
  )
}

// Hook to use the context
export function useAppContext() {
  const context = useContext(AppContext)
  if (!context) {
    throw new Error('useAppContext must be used within an AppProvider')
  }
  return context
}