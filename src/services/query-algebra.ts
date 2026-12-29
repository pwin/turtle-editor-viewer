import { dotLabel } from './query-plan'

/**
 * A SPARQL query's algebra, as SemOps System writes it, read and drawn.
 *
 * The algebra is what a query means once its syntax is gone: which patterns are
 * joined, where a FILTER applies, what an OPTIONAL is a left join of. SemOps
 * System writes it in SSE, the S-expression notation Jena introduced
 * (`sparqlAlgebra` in semops-wasm, from 0.37.0):
 *
 *     SELECT ?s WHERE { ?s ?p ?o }   ->   (project (?s) (bgp (triple ?s ?p ?o)))
 *
 * This reads that text into a tree and draws it in the diagram pane, operators
 * as boxes, the way the query plan is drawn. The two answer different
 * questions. The plan says how the engine ran the query over the data and what
 * each step produced; the algebra says what the query asked, and needs no data.
 */

/** An SSE expression: an atom (a symbol, variable, IRI or literal) or a list. */
export type Sse = string | Sse[]

/**
 * SSE text as nested lists. Atoms keep their text exactly: an IRI its angle
 * brackets, a literal its quotes, escapes and any `@lang` or `^^<datatype>`.
 */
export function parseSse(text: string): Sse {
  const tokens = tokenize(text)
  let at = 0
  const read = (): Sse => {
    const token = tokens[at++]
    if (token === undefined) throw new Error('The algebra ended in the middle of an expression')
    if (token === ')') throw new Error('The algebra has a ) with no ( to close')
    if (token !== '(') return token
    const list: Sse[] = []
    for (;;) {
      if (at >= tokens.length) throw new Error('The algebra has a ( that is never closed')
      if (tokens[at] === ')') {
        at++
        return list
      }
      list.push(read())
    }
  }
  const tree = read()
  if (at < tokens.length) throw new Error('The algebra has text after its expression')
  return tree
}

function tokenize(text: string): string[] {
  const tokens: string[] = []
  const ends = (c: string) => /[\s()]/.test(c)
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (/\s/.test(c)) {
      i++
      continue
    }
    if (c === '(' || c === ')') {
      tokens.push(c)
      i++
      continue
    }
    let j = i
    if (c === '<') {
      // An IRI may hold parentheses, so it runs to its closing bracket.
      j = text.indexOf('>', i) + 1 || text.length
    } else if (c === '"') {
      j++
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1
      j++
      // A language tag or a datatype runs on from the closing quote.
      while (j < text.length && !ends(text[j])) {
        j = text[j] === '<' ? text.indexOf('>', j) + 1 || text.length : j + 1
      }
    } else {
      while (j < text.length && !ends(text[j])) j++
    }
    tokens.push(text.slice(i, j))
    i = j
  }
  return tokens
}

/**
 * The operators of the algebra: each is a box in the diagram, and its operands
 * that are operators too are its children. Everything else -- expressions,
 * variable lists, property paths, a triple's terms -- is detail written in the
 * box. The names are the ones spargebra, under SemOps System, writes.
 */
const OPERATORS = new Set([
  'project', 'distinct', 'reduced', 'slice', 'order', 'group', 'extend', 'filter',
  'join', 'leftjoin', 'lateral', 'minus', 'union', 'graph', 'service', 'bgp', 'path',
  'table', 'base', 'dataset', 'ask', 'construct', 'describe',
  'update', 'insertData', 'deleteData', 'modify', 'load', 'clear', 'create', 'drop',
])

const isOperator = (expr: Sse): expr is [string, ...Sse[]] =>
  Array.isArray(expr) && typeof expr[0] === 'string' && OPERATORS.has(expr[0])

/** The edge labels where the order of an operator's children matters. */
const ROLES: Record<string, string[]> = {
  leftjoin: ['required', 'optional'],
  minus: ['', 'minus'],
  lateral: ['', 'lateral'],
}

export interface AlgebraNode {
  id: string
  operator: string
  /** What the box says beside the operator's name, one item a line. */
  detail: string[]
  children: AlgebraNode[]
  /** How this node feeds its parent, where the order matters: `optional`, ... */
  role?: string
}

/** `PREFIX ex: <...>` declarations in a query, to write its IRIs back short. */
export function queryPrefixes(query: string): Record<string, string> {
  const prefixes: Record<string, string> = {}
  for (const m of query.matchAll(/\bPREFIX\s+([A-Za-z][\w.-]*)?:\s*<([^>]*)>/gi)) {
    prefixes[m[1] ?? ''] = m[2]
  }
  return prefixes
}

const XSD = 'http://www.w3.org/2001/XMLSchema#'

/** Datatypes whose literals Turtle writes bare, and the lexical forms it writes that way. */
const BARE: Record<string, RegExp> = {
  [`${XSD}integer`]: /^[+-]?\d+$/,
  [`${XSD}decimal`]: /^[+-]?\d*\.\d+$/,
  [`${XSD}double`]: /^[+-]?(\d+\.?\d*|\.\d+)[eE][+-]?\d+$/,
  [`${XSD}boolean`]: /^(true|false)$/,
}

/**
 * An atom as it reads best, as Turtle would write it: an IRI under one of the
 * query's prefixes where one fits, a number or a boolean bare, and any other
 * datatype under a prefix, `xsd:` among them.
 */
function writeAtom(atom: string, prefixes: Record<string, string>): string {
  const typed = /^("(?:[^"\\]|\\.)*")\^\^<([^>]*)>$/.exec(atom)
  if (typed) {
    const [, quoted, datatype] = typed
    const lexical = quoted.slice(1, -1)
    if (BARE[datatype]?.test(lexical)) return lexical
    const short = writeAtom(`<${datatype}>`, { xsd: XSD, ...prefixes })
    return `${quoted}^^${short}`
  }
  if (!atom.startsWith('<') || !atom.endsWith('>')) return atom
  const iri = atom.slice(1, -1)
  let best: [string, string] | undefined
  for (const [prefix, namespace] of Object.entries(prefixes)) {
    if (namespace && iri.startsWith(namespace) && (!best || namespace.length > best[1].length)) {
      best = [prefix, namespace]
    }
  }
  if (!best) return atom
  const local = iri.slice(best[1].length)
  return /^[\w-]*$/.test(local) ? `${best[0]}:${local}` : atom
}

/** An expression written back on one line, IRIs shortened where they can be. */
export function writeSse(expr: Sse, prefixes: Record<string, string> = {}): string {
  return typeof expr === 'string'
    ? writeAtom(expr, prefixes)
    : `(${expr.map(e => writeSse(e, prefixes)).join(' ')})`
}

/**
 * An operand as a box shows it: a list of variables, such as a projection's,
 * without its brackets; anything else, an expression above all, as written.
 */
function writeOperand(expr: Sse, prefixes: Record<string, string>): string {
  const isVariable = (e: Sse) => typeof e === 'string' && (e.startsWith('?') || e.startsWith('$'))
  if (Array.isArray(expr) && expr.length > 0 && expr.every(isVariable)) return expr.join(' ')
  return writeSse(expr, prefixes)
}

/** The algebra as a tree of operators. `prefixes` shortens the IRIs it shows. */
export function algebraTree(sse: Sse, prefixes: Record<string, string> = {}): AlgebraNode {
  let next = 0
  const build = (expr: Sse, role?: string): AlgebraNode => {
    if (!isOperator(expr)) {
      return { id: `a${next++}`, operator: writeSse(expr, prefixes), detail: [], children: [], role }
    }
    const [operator, ...operands] = expr
    const node: AlgebraNode = { id: `a${next++}`, operator, detail: [], children: [], role }
    const roles = ROLES[operator] ?? []
    for (const operand of operands) {
      if (operator === 'bgp' && Array.isArray(operand) && operand[0] === 'triple') {
        // A basic graph pattern's triples, one a line: the box reads as the pattern.
        node.detail.push(operand.slice(1).map(term => writeSse(term, prefixes)).join(' '))
      } else if (isOperator(operand)) {
        node.children.push(build(operand, roles[node.children.length] || undefined))
      } else {
        node.detail.push(writeOperand(operand, prefixes))
      }
    }
    return node
  }
  return build(sse)
}

function flatten(node: AlgebraNode): AlgebraNode[] {
  return [node, ...node.children.flatMap(flatten)]
}

/** Each kind of operator's colours: where the data comes from, what filters, what shapes. */
function colours(operator: string): { fill: string; border: string } {
  if (operator === 'bgp' || operator === 'path' || operator === 'table' || operator === 'service') {
    return { fill: '#e7f1ff', border: '#0d6efd' }
  }
  if (operator === 'filter') return { fill: '#fff3cd', border: '#ffc107' }
  if (['join', 'leftjoin', 'lateral', 'minus', 'union', 'graph'].includes(operator)) {
    return { fill: '#f8f9fa', border: '#6c757d' }
  }
  if (['update', 'insertData', 'deleteData', 'modify', 'load', 'clear', 'create', 'drop'].includes(operator)) {
    return { fill: '#d1e7dd', border: '#198754' }
  }
  return { fill: '#e2e3e5', border: '#adb5bd' }
}

/**
 * The algebra as a Graphviz digraph, laid out as the plan is: the data at the
 * leaves, flowing up into the operators that combine and shape it. Where the
 * order of an operator's children matters, the edges say which is which: a
 * left join's required side and its optional one.
 */
export function generateAlgebraDot(tree: AlgebraNode, layoutDirection = 'BT'): string {
  const nodes = flatten(tree)
  const lines = [
    'digraph QueryAlgebra {',
    `  rankdir="${layoutDirection}";`,
    '  node [shape="box", style="rounded,filled", fontname="Helvetica", fontsize=10];',
    '  edge [fontname="Helvetica", fontsize=9, color="#6c757d"];',
    '',
  ]
  for (const node of nodes) {
    const { fill, border } = colours(node.operator)
    lines.push(`  "${node.id}" [label="${dotLabel([node.operator, ...node.detail])}",fillcolor="${fill}",color="${border}"];`)
  }
  lines.push('')
  for (const node of nodes) {
    for (const child of node.children) {
      lines.push(`  "${child.id}" -> "${node.id}"${child.role ? ` [label="${dotLabel([child.role])}"]` : ''};`)
    }
  }
  lines.push('}')
  return lines.join('\n')
}

/**
 * SSE laid out for reading: an expression that fits on a line stays on it, and
 * one that does not puts each operand on a line of its own, indented under it.
 */
export function formatSse(expr: Sse, prefixes: Record<string, string> = {}, width = 72, indent = 0): string {
  const flat = writeSse(expr, prefixes)
  if (typeof expr === 'string' || indent + flat.length <= width || expr.length < 2) return flat
  const pad = ' '.repeat(indent + 2)
  const [head, ...rest] = expr
  const first = writeSse(head, prefixes)
  return `(${first}\n${rest.map(e => pad + formatSse(e, prefixes, width, indent + 2)).join('\n')})`
}

export type SseTokenKind = 'paren' | 'operator' | 'variable' | 'iri' | 'literal' | 'symbol' | 'space'

/** SSE text in tokens for colouring: brackets, operators, variables, IRIs and literals. */
export function highlightSse(text: string): { text: string; kind: SseTokenKind }[] {
  const out: { text: string; kind: SseTokenKind }[] = []
  const pattern = /(\s+)|([()])|("(?:[^"\\]|\\.)*"(?:@[\w-]+|\^\^(?:<[^>]*>|\S+?(?=[\s()])))?)|(<[^>]*>)|([^\s()]+)/g
  let afterParen = false
  for (const m of text.matchAll(pattern)) {
    const [token, space, paren, literal, iri, atom] = m
    if (space) out.push({ text: token, kind: 'space' })
    else if (paren) out.push({ text: token, kind: 'paren' })
    else if (literal) out.push({ text: token, kind: 'literal' })
    else if (iri) out.push({ text: token, kind: 'iri' })
    else if (atom) {
      const kind: SseTokenKind = atom.startsWith('?') || atom.startsWith('$')
        ? 'variable'
        : afterParen && (OPERATORS.has(atom) || atom === 'triple')
          ? 'operator'
          : atom.includes(':') ? 'iri' : 'symbol'
      out.push({ text: token, kind })
    }
    if (!space) afterParen = paren === '('
  }
  return out
}
