import util from 'util'
import pg from 'pg'
import compat from '../../src/pg.js'

export const drivers = { pg, compat }
export const base = { host: 'localhost', port: 5432, user: 'postgres_js_test', database: 'postgres_js_test' }

const fields = [
  'code', 'message', 'severity', 'detail', 'hint', 'position', 'internalPosition', 'internalQuery', 'where', 'schema',
  'table', 'column', 'dataType', 'constraint'
]

// Errors of the server are compared in full, those of the driver only by being errors
export function failure(e) {
  return e && e.severity
    ? { error: Object.fromEntries(fields.filter(k => e[k] !== undefined).map(k => [k, e[k]])) }
    : { error: 'driver' }
}

export function plain(x) {
  return x === null || typeof x !== 'object' || x instanceof Date || Buffer.isBuffer(x) ? x
    : typeof x.toPostgres === 'function' ? { interval: { ...x }, text: x.toPostgres().split(' ').sort().join(' '), iso: x.toISO() }
    : Array.isArray(x) ? x.map(plain)
    : Object.fromEntries(Object.entries(x).map(([k, v]) => [k, plain(v)]))
}

export function result(x) {
  return Array.isArray(x) ? x.map(result) : x === undefined ? 'nothing' : {
    command: x.command,
    rowCount: x.rowCount,
    oid: x.oid,
    rows: plain(x.rows),
    fields: x.fields.map(f => [f.name, f.tableID > 0, f.columnID, f.dataTypeID < 16384 ? f.dataTypeID : 'custom', f.format])
  }
}

export const show = x => util.inspect(x, { depth: 20, breakLength: 160, maxArrayLength: null, maxStringLength: null })
// Where a and b differ, by path
export function differences(a, b, path = '') {
  if (util.isDeepStrictEqual(a, b))
    return []

  const deep = x => x !== null && typeof x === 'object' && !(x instanceof Date) && !Buffer.isBuffer(x)
  return deep(a) && deep(b) && Array.isArray(a) === Array.isArray(b)
    ? [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(k => differences(a[k], b[k], path + '.' + k))
    : [path + ': pg ' + show(a) + ' | compat ' + show(b)]
}

export const settle = promise => promise.then(result, failure)
export const attempt = fn => {
  try {
    return settle(Promise.resolve(fn()))
  } catch (e) {
    return Promise.resolve(failure(e))
  }
}
