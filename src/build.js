import { Errors } from './errors.js'
import { Parameter, infer } from './types.js'

export const isQuery = Symbol('query')

class NotTagged {
  then() { notTagged() }
  catch() { notTagged() }
  finally() { notTagged() }
}

export class Identifier extends NotTagged {
  constructor(value) {
    super()
    this.value = value
  }
}

export class Join {
  constructor(separator, items) {
    this.separator = separator
    this.items = items
  }
}

export const joinStrings = Object.assign(['', ''], { raw: ['', ''] })

export class Builder extends NotTagged {
  constructor(first, rest) {
    super()
    this.first = first
    this.rest = rest
  }
}

export function build(query, options) {
  const values = []
      , oids = []
      , o = { transform: options.transform, infer: options.infer !== false, resolve: options.resolve, values, oids, dynamic: !query.tagged }

  const text = query.tagged
    ? stringify(query, o)
    : (query.args.forEach(x => value(x, o)), '' + query.strings[0])

  if (values.length >= 65534)
    throw Errors.generic('MAX_PARAMETERS_EXCEEDED', 'Max number of parameters (65534) exceeded')

  return { strings: query.strings, dynamic: o.dynamic, text, values, oids }
}

function stringify(q, o) {
  let string = q.strings[0]

  for (let i = 1; i < q.strings.length; i++)
    string += part(string, q.args[i - 1], o, q.strings[i]) + q.strings[i]

  return string
}

function part(before, x, o, after = '') {
  if (x instanceof Builder || x instanceof Identifier || isFragment(x) || (Array.isArray(x) && isFragment(x[0])))
    o.dynamic = true

  return isFragment(x) && x.strings === joinStrings ? joined(x.args[0], o, before, after)
    : x instanceof Join ? joined(x, o, '', '')
    : x instanceof Builder ? helper(before, x, o)
    : isFragment(x) ? fragment(x, o)
    : x instanceof Identifier ? x.value
    : Array.isArray(x) && isFragment(x[0]) ? x.reduce((acc, x) => acc + ' ' + fragment(x, o), '')
    : value(x, o)
}

function joined(join, o, before, after) {
  let text = ''
  join.items.forEach((item, i) => {
    i > 0 && (text = spaced(text, fragment(join.separator, o)))
    text = spaced(text, part('', item, o))
  })
  before && text && !/\s$/.test(before) && !/^\s/.test(text) && (text = ' ' + text)
  after && text && !/^\s/.test(after) && !/\s$/.test(text) && (text = text + ' ')
  return text
}

function spaced(a, b) {
  return a && b && !/\s$/.test(a) && !/^\s/.test(b) ? a + ' ' + b : a + b
}

function isFragment(x) {
  return !!x && x[isQuery] === true
}

function fragment(q, o) {
  return q.tagged ? stringify(q, o) : q.strings[0]
}

export function value(x, o) {
  let v = x instanceof Parameter ? x.value : x
  if (v === undefined) {
    v = o.transform.undefined
    if (v === undefined)
      throw Errors.generic('UNDEFINED_VALUE', 'Undefined values are not allowed')
    x instanceof Parameter || (x = v)
  }
  o.values.push(v)
  o.oids.push(x instanceof Parameter ? o.resolve(x.type) : o.infer ? infer(x) : 0)
  return '$' + o.values.length
}

const builders = {
  values,
  in: (...xs) => {
    const x = values(...xs)
    return x === '()' ? '(null)' : x
  },
  select,
  update,
  insert,
  call
}

function call(first, rest, o) {
  if (first === null || typeof first !== 'object' || Array.isArray(first) || isFragment(first))
    return select(first, rest, o)

  return columns(first, rest).map(x =>
    escapeIdentifier(column(x, o)) + ' => ' + part('values', first[x], o)
  ).join(',')
}

const clauses = Object.assign(Object.create(null), { in: 'in', values: 'values', select: 'select', returning: 'select', set: 'update', distinct: 'select' })
    , stops = new Set([
      'from', 'where', 'on', 'to', 'join', 'group', 'order', 'by', 'having', 'limit', 'offset', 'union',
      'intersect', 'except', 'using', 'with', 'table', 'grant', 'revoke', 'delete', 'update', 'conflict',
      'do', 'nothing', 'window', 'over', 'partition', 'filter', 'lateral', 'cross', 'inner', 'left', 'right',
      'full', 'outer', 'natural', 'into'
    ])
    , operators = new Set([
      'and', 'or', 'not', 'is', 'like', 'ilike', 'between', 'case', 'when', 'then', 'else', 'exists', 'in'
    ])
    , calls = new Set(['left', 'right', 'filter', 'over'])
    , compounds = Object.assign(Object.create(null), { from: ['distinct'], to: ['similar'], group: ['within'], distinct: ['is', 'not'] })

function helper(before, x, o) {
  const kind = context(before)
  return kind ? builders[kind](x.first, x.rest, o) : identifiers(typeof x.first === 'string' ? [x.first].concat(x.rest) : x.first, o)
}

function context(sql) {
  const words = []

  let i = sql.length - 1
    , depth = 0
    , bare = true
    , ends = 0
    , expectInsert = false
    , cuts
    , cut
    , spans

  const dashes = []
  for (let j = sql.indexOf('--'); j > -1; j = sql.indexOf('--', j + 2))
    dashes.push(j)

  let dash = dashes.length - 1
    , eol = dash > -1 ? sql.indexOf('\n', dashes[dash]) : -1

  while (i >= 0) {
    const c = sql[i]
    if ((c === '\'' || c === '$') && (spans || (spans = quoted(sql))).has(i)) {
      bare = false
      i = spans.get(i) - 1
    } else if (c === ')') {
      depth++
      bare = false
      i--
    } else if (c === '(') {
      if (depth === 0) {
        const word = previous(sql, i - 1)
        if (words.length === 0)
          return word === 'in' || word === 'values' ? word : word && !clauses[word] && !stops.has(word) && !operators.has(word) ? 'call' : 'select'
        return 'select'
      }
      depth--
      i--
    } else if (c === '\'' || c === '"') {
      const end = i
      bare = false
      i--
      while (i >= 0 && !(sql[i] === c && sql[i - 1] !== c))
        sql[i] === c ? i -= 2 : i--
      i--
      if (sql[i] === '.')
        i--
      else if (depth === 0 && c === '"' && sql[end + 1] === '.' && words.length)
        words[words.length - 1] = sql.slice(i + 1, end + 1) + words[words.length - 1]
      else if (depth === 0 && c === '"')
        words.push(sql.slice(i + 1, end + 1))
    } else if (isWord(c)) {
      const end = i + 1
      while (i >= 0 && (isWord(sql[i]) || sql[i] === '.'))
        i--
      const word = depth === 0 && sql.slice(i + 1, end).toLowerCase()
      if (word && expectInsert)
        return word === 'insert' ? 'insert' : null
      if (word && clauses[word] && (word !== 'in' || bare) && !compound(word, sql, i, end))
        return clauses[word]
      if (word === 'into') {
        if (words.length !== 1 && (words.length !== 3 || words[1] !== 'as'))
          return null
        expectInsert = true
      }
      if (word === 'insert' && !words.length)
        return 'insert'
      if (word && bare && operators.has(word))
        return null
      if (word === 'end')
        ends++
      else if (word === 'case' && !ends--)
        return null
      if (word && !expectInsert && stops.has(word) && !(calls.has(word) && following(sql, end) === '(') && !compound(word, sql, i, end))
        return null
      word && words.push(word)
      bare = false
    } else if (c === '/' && sql[i - 1] === '*') {
      i -= 2
      for (let n = 1; i > 0 && n;)
        sql[i] === '/' && sql[i - 1] === '*' ? (n++, i -= 2) : sql[i] === '*' && sql[i - 1] === '/' ? (n--, i -= 2) : i--
    } else if (c === '\n' && dash > -1) {
      if (dashes[dash] > i) {
        while (dashes[dash] > i)
          dash--
        eol = dash > -1 ? sql.indexOf('\n', dashes[dash]) : -1
      }
      if (eol === i) {
        const start = sql.lastIndexOf('\n', i - 1) + 1
        if (cuts || /['"]|\*\//.test(sql.slice(start, i))) {
          cuts || (cuts = comments(sql, i), cut = cuts.length - 1)
          while (cuts[cut] >= i)
            cut--
          cuts[cut] >= start && (i = cuts[cut])
        } else {
          i = sql.indexOf('--', start)
        }
      }
      i--
    } else {
      /\s/.test(c) || (bare = false)
      i--
    }
  }
  return null
}

function following(sql, i) {
  while (i < sql.length && /\s/.test(sql[i]))
    i++
  return sql[i]
}

function quoted(sql) {
  const xs = new Map()
  if (/[eE]'|\$\D/.test(sql))
    comments(sql, sql.length, xs)
  return xs
}

const dollar = /\$(?:[A-Za-z_\x80-\uffff][\w\x80-\uffff]*)?\$/y

function comments(sql, end, spans) {
  const xs = []
  for (let i = 0, c, n, s, m; i < end; i++) {
    c = sql.charCodeAt(i)
    if (c === 45 && sql.charCodeAt(i + 1) === 45) {
      xs.push(i)
      i = sql.indexOf('\n', i)
      i < 0 && (i = end)
    } else if (c === 39 && (sql[i - 1] === 'e' || sql[i - 1] === 'E') && !isWord(sql[i - 2] || ' ')) {
      for (s = i++; i < end && (sql[i] !== '\'' || sql[i + 1] === '\''); i++)
        (sql[i] === '\\' || sql[i] === '\'') && i++
      spans && spans.set(i, s - 1)
    } else if (c === 36 && !isWord(sql[i - 1] || ' ') && (dollar.lastIndex = i, m = dollar.exec(sql))) {
      s = i
      i = sql.indexOf(m[0], i + m[0].length)
      i < 0 ? (i = end) : (i += m[0].length - 1, spans && spans.set(i, s))
    } else if (c === 39 || c === 34) {
      i = sql.indexOf(sql[i], i + 1)
      i < 0 && (i = end)
    } else if (c === 47 && sql.charCodeAt(i + 1) === 42) {
      for (n = 1, i += 2; n && i < end; i++)
        sql.startsWith('/*', i) ? (n++, i++) : sql.startsWith('*/', i) && (n--, i++)
      i--
    }
  }
  return xs
}

function isWord(x) {
  return x >= 'a' ? x <= 'z' || x >= '\x80' : x >= 'A' ? x <= 'Z' || x === '_' : x >= '0' ? x <= '9' : x === '$'
}

function compound(word, sql, i, end) {
  const x = compounds[word]
  return x && x.includes(previous(sql, i))
    || word === 'with' && /^\s+time\s+zone\b/i.test(sql.slice(end))
}

function previous(sql, i) {
  while (i >= 0 && /\s/.test(sql[i]))
    i--

  if (sql[i] === '"')
    return '"'

  const end = i + 1
  while (i >= 0 && (isWord(sql[i]) || sql[i] === '.'))
    i--

  return sql.slice(i + 1, end).toLowerCase()
}

function valuesBuilder(first, columns, o) {
  return first.map(row =>
    '(' + columns.map(x => part('values', row[x], o)).join(',') + ')'
  ).join(',')
}

function isRow(x) {
  return x !== null && typeof x === 'object' && !isFragment(x)
    && !(x instanceof Date || x instanceof Uint8Array || x instanceof Parameter)
}

function values(first, rest, o) {
  const rows = Array.isArray(first) && first.length > 0 && isRow(first[0])
      , picked = columns(rows ? first[0] : first, rest, rows ? first : null)

  return valuesBuilder(rows ? first : [first], picked, o)
}

function update(first, rest, o) {
  const picked = columns(first, rest)
  picked.length || empty('update')

  return picked.map(x =>
    escapeIdentifier(column(x, o)) + '=' + part('values', first[x], o)
  )
}

function insert(first, rest, o) {
  if (Array.isArray(first) && !first.length && !rest.length)
    empty('insert')

  if (Array.isArray(first) && first.every(x => typeof x === 'string'))
    return '(' + escapeIdentifiers(first.concat(rest.flat()), o) + ')'

  const picked = columns(Array.isArray(first) ? first[0] || {} : first, rest, Array.isArray(first) ? first : null)
  picked.length || empty('insert')

  return '(' + escapeIdentifiers(picked, o) + ')values' + valuesBuilder(Array.isArray(first) ? first : [first], picked, o)
}

function columns(first, rest, rows) {
  if (rest.length)
    return rest.flat()

  // A later row can have keys that the first row lacks: take the keys of every row, so that such a
  // value is not dropped silently, and a row without the key fails like any other undefined value
  return rows
    ? [...new Set(rows.flatMap(row => isRow(row) ? Object.keys(row) : []))]
    : Object.keys(first)
}

function empty(x) {
  throw Errors.generic('NO_COLUMNS', 'The ' + x + ' helper got no columns')
}

function identifiers(first, o) {
  return Array.isArray(first)
    ? first.map(x => member(x, o)).join(',')
    : member(first, o)
}

function member(x, o) {
  return isFragment(x) ? fragment(x, o) : x instanceof Identifier ? x.value : escapeIdentifier(column(x, o))
}

function select(first, rest, o) {
  typeof first === 'string' && (first = [first].concat(rest))
  if (Array.isArray(first))
    return identifiers(first, o)

  return columns(first, rest).map(x => {
    const v = first[x]
    return (
      isFragment(v) ? fragment(v, o) :
      v instanceof Identifier ? v.value :
      value(v, o)
    ) + ' as ' + escapeIdentifier(column(x, o))
  }).join(',')
}

function column(x, o) {
  return o.transform.column.to ? o.transform.column.to(x) : x
}

function escapeIdentifiers(xs, o) {
  return xs.map(x => escapeIdentifier(column(x, o))).join(',')
}

export function escapeIdentifier(x) {
  return '"' + x.replace(/"/g, '""').replace(/\./g, '"."') + '"'
}

export function notTagged() {
  throw Errors.generic('NOT_TAGGED_CALL', 'Query not called as a tagged template literal')
}
