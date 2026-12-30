import fs from 'fs'
import { EventEmitter } from 'events'
import postgres, { PostgresError } from './index.js'
import Rows from './result.js'
import { chained } from './query.js'
import { Types, parseArray, parseTimestamp } from './types.js'

const attach = Symbol('attach')
    , settled = Symbol('settled')
    , eager = Symbol('eager')
    , noop = () => {}

// Options of pg without an equivalent here
const ignored = [
  'Client', 'Promise', 'binary', 'client_encoding', 'connection', 'log', 'maxUses', 'replication', 'scramMaxIterations', 'verify'
]

const builtins = {
  BOOL: 16, BYTEA: 17, CHAR: 18, INT8: 20, INT2: 21, INT4: 23, REGPROC: 24, TEXT: 25, OID: 26, TID: 27, XID: 28,
  CID: 29, JSON: 114, XML: 142, PG_NODE_TREE: 194, SMGR: 210, PATH: 602, POLYGON: 604, CIDR: 650, FLOAT4: 700,
  FLOAT8: 701, ABSTIME: 702, RELTIME: 703, TINTERVAL: 704, CIRCLE: 718, MACADDR8: 774, MONEY: 790, MACADDR: 829,
  INET: 869, ACLITEM: 1033, BPCHAR: 1042, VARCHAR: 1043, DATE: 1082, TIME: 1083, TIMESTAMP: 1114, TIMESTAMPTZ: 1184,
  INTERVAL: 1186, TIMETZ: 1266, BIT: 1560, VARBIT: 1562, NUMERIC: 1700, REFCURSOR: 1790, REGPROCEDURE: 2202,
  REGOPER: 2203, REGOPERATOR: 2204, REGCLASS: 2205, REGTYPE: 2206, UUID: 2950, TXID_SNAPSHOT: 2970, PG_LSN: 3220,
  PG_NDISTINCT: 3361, PG_DEPENDENCIES: 3402, TSVECTOR: 3614, TSQUERY: 3615, GTSVECTOR: 3642, REGCONFIG: 3734,
  REGDICTIONARY: 3769, JSONB: 3802, REGNAMESPACE: 4089, REGROLE: 4096
}

// Arrays that pg returns as the text Postgres sends
const unparsed = [
  143, 271, 629, 719, 775, 1002, 1003, 1006, 1010, 1011, 1012, 1013, 1018, 1019, 1020, 1027, 1034, 1263, 1561, 1563,
  2201, 2207, 2208, 2209, 2210, 2211, 2287, 2949, 3221, 3643, 3645, 3735, 3770, 3905, 3909, 3911, 3913, 3927, 4073,
  4090, 4097, 5039
]

const units = ['years', 'months', 'days', 'hours', 'minutes']
    , interval = /^(?:([+-]?\d+) years? ?)?(?:([+-]?\d+) mons? ?)?(?:([+-]?\d+) days? ?)?(?:([+-])?(\d+):(\d\d):(\d\d)(?:\.(\d+))?)?/

class Interval {
  constructor(x) {
    const [, years, months, days, sign, hours, minutes, seconds, fraction = ''] = interval.exec(x)
        , time = sign === '-' ? -1 : 1
        , values = {
          years: +years,
          months: +months,
          days: +days,
          hours: time * hours,
          minutes: time * minutes,
          seconds: time * seconds,
          milliseconds: time * fraction.padEnd(6, '0') / 1000
        }

    for (const k in values)
      values[k] && (this[k] = values[k])
  }

  toPostgres() {
    const seconds = this.#seconds()
    return units.filter(k => this[k]).map(k => this[k] + ' ' + k).concat(seconds ? seconds + ' seconds' : []).join(' ') || '0'
  }

  toISOString() {
    const [years, months, days, hours, minutes] = units.map(k => this[k] || 0)
    return 'P' + years + 'Y' + months + 'M' + days + 'DT' + hours + 'H' + minutes + 'M' + this.#seconds() + 'S'
  }

  toISO() {
    return this.toISOString()
  }

  #seconds() {
    return +((this.seconds || 0) + (this.milliseconds || 0) / 1000).toFixed(6)
  }
}

// Where the values of pg differ from those of Postgres.js
const known = Types({
  infer: false,
  types: {
    date: { from: [1082, 1114], parse: parseTimestamp },
    interval: { from: [1186], parse: x => new Interval(x) },
    point: { from: [600], parse: point },
    circle: { from: [718], parse: circle },
    numerics: { from: [1231], parse: x => parseArray(x, parseFloat) },
    unparsed: { from: unparsed, parse: x => x }
  }
})

let overrides = null
  , int8 = false

// Used for what neither the options nor the environment give
export const defaults = {
  get parseInt8() {
    return int8
  },
  set parseInt8(x) {
    int8 = x
    types.setTypeParser(20, x ? known.parser(23) : known.parser(20))
    types.setTypeParser(1016, x ? known.parser(1007) : known.parser(1016))
  }
}

export const types = {
  builtins,
  getTypeParser: oid => overrides && overrides[oid] || known.parser(oid),
  setTypeParser(oid, format, parse = format) {
    if (typeof parse !== 'function')
      throw new TypeError('setTypeParser needs a function')

    format === 'binary' || (overrides = { ...overrides, [oid]: parse })
  }
}

function point(x) {
  const [a, b] = x.slice(1, -1).split(',')
  return { x: +a, y: +b }
}

function circle(x) {
  const [a, b, radius] = x.replace(/[<>()]/g, '').split(',')
  return { x: +a, y: +b, radius: +radius }
}

class Result {
  constructor(x) {
    this.command = x.command && x.command.split(' ', 1)[0]
    this.rowCount = x.count
    this.oid = x.command === 'INSERT' ? 0 : null
    this.rows = plain(x)
    this.fields = (x.columns || []).map(field)
  }
}

// Much faster than slice(), which is slow on a subclass of Array
function plain(x) {
  const rows = new Array(x.length)
  for (let i = 0; i < x.length; i++)
    rows[i] = x[i]
  return rows
}

function field(x) {
  return { name: x.name, tableID: x.table, columnID: x.number, dataTypeID: x.type, format: 'text' }
}

function results(x) {
  return x instanceof Rows ? new Result(x) : x.map(results)
}

const names = {
  schema_name: 'schema',
  table_name: 'table',
  column_name: 'column',
  data_type_name: 'dataType',
  constraint_name: 'constraint',
  internal_position: 'internalPosition',
  internal_query: 'internalQuery'
}

function named(error) {
  if (error instanceof PostgresError) {
    for (const k in names)
      k in error && (error[names[k]] = error[k])
  }
  return error
}

// What pg sends for a parameter
function value(x) {
  return x === null || x === undefined ? null
    : typeof x !== 'object' ? '' + x
    : ArrayBuffer.isView(x) ? Buffer.from(x.buffer, x.byteOffset, x.byteLength)
    : x instanceof Date ? timestamp(x)
    : Array.isArray(x) ? '{' + x.map(element).join(',') + '}'
    : typeof x.toPostgres === 'function' ? value(x.toPostgres(value))
    : JSON.stringify(x)
}

function element(x) {
  const v = value(x)
  return v === null ? 'NULL'
    : Array.isArray(x) ? v
    : typeof v !== 'string' ? '\\\\x' + v.toString('hex')
    : '"' + v.replace(/[\\"]/g, '\\$&') + '"'
}

// Local time with its offset, so that a timestamp or a date column gets the local one
function timestamp(x) {
  const utc = defaults.parseInputDatesAsUTC
      , offset = utc ? 0 : -x.getTimezoneOffset()
      , minutes = Math.abs(offset)
      , [year, month, day, hour, minute, second] = utc
        ? [x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate(), x.getUTCHours(), x.getUTCMinutes(), x.getUTCSeconds()]
        : [x.getFullYear(), x.getMonth(), x.getDate(), x.getHours(), x.getMinutes(), x.getSeconds()]

  return pad(year < 1 ? 1 - year : year, 4) + '-' + pad(month + 1) + '-' + pad(day)
    + 'T' + pad(hour) + ':' + pad(minute) + ':' + pad(second) + '.' + pad(x.getMilliseconds(), 3)
    + (offset < 0 ? '-' : '+') + pad(Math.floor(minutes / 60)) + ':' + pad(minutes % 60)
    + (year < 1 ? ' BC' : '')
}

function pad(x, n = 2) {
  return String(x).padStart(n, '0')
}

function check(config, ...xs) {
  if (config === null || config === undefined)
    throw new TypeError('Client was passed a null or undefined query')

  callbacks(config.callback, ...xs)
  if (typeof config.submit === 'function')
    throw new TypeError('Query objects such as pg-cursor and pg-query-stream are not supported')
}

function callbacks(...xs) {
  if (xs.some(x => typeof x === 'function'))
    throw new TypeError('Callbacks are not supported, use the returned promise')
}

function send(sql, options, config, values, done) {
  const x = typeof config === 'string' ? { text: config } : config
      , args = (values || x.values || []).map(value)
      , prepare = !!x.name || (!!options.prepare && args.length > 0)
      , parsers = x.types || options.types
      , timeout = x.query_timeout || options.query_timeout
      , text = x.name && typeof x.text !== 'string' ? options.names.get(x.name) : x.text

  if (typeof text !== 'string')
    throw new Error('A query must have either text or a name. Supplying neither is unsupported.')

  x.name && options.names.set(x.name, text)
  const q = sql.unsafe(text, args, {
    prepare,
    untyped: true,
    simple: !prepare && args.length === 0 && x.queryMode !== 'extended'
  })

  x.rowMode === 'array' && q.values()
  parsers
    ? q.parsers(c => parsers.getTypeParser(c.type, 'text'))
    : overrides && q.parsers(overrides)

  if (timeout)
    return limited(q, timeout, done)

  return q.watch(
    x => (done && done(), results(x)),
    error => (done && done(), chained(named(error)))
  )
}

function limited(q, timeout, done) {
  let late = false
  const timer = setTimeout(() => (late = true, q.cancel().catch(noop)), timeout)
      , settle = () => (clearTimeout(timer), done && done())

  return q.watch(
    x => (settle(), results(x)),
    error => (settle(), chained(late ? Object.assign(new Error('Query read timeout'), { cause: error }) : named(error)))
  )
}

class Session extends EventEmitter {
  #options
  #sql = null
  #active = 0
  #waiting = []
  #after = null

  constructor(options) {
    super()
    this.#options = options
    this.pipeline = !!options.pipeline
    this[eager] = false
  }

  get processID() {
    return this.#sql && this.#sql.state.pid
  }

  query(config, values, callback) {
    check(config, values, callback)
    return this.#free()
      ? this.#send(config, values)
      : new Promise((resolve, reject) => this.#waiting.push({ config, values, resolve, reject }))
  }

  escapeIdentifier(x) {
    return escapeIdentifier(x)
  }

  escapeLiteral(x) {
    return escapeLiteral(x)
  }

  [attach](sql) {
    this.#sql = sql
    this.#next()
  }

  // Runs fn once every query made so far has finished
  [settled](fn) {
    this.#sql && (this.#active || this.#waiting.length) ? this.#after = fn : fn()
  }

  // Without pipeline a query is held back until the one before it has finished
  #free() {
    return this.#sql !== null && (this.pipeline || this[eager] || this.#active === 0)
  }

  #send(config, values) {
    try {
      const promise = send(this.#sql, this.#options, config, values, () => (this.#active--, this.#next()))
      this.#active++
      return promise
    } catch (error) {
      return Promise.reject(error)
    }
  }

  #next() {
    while (this.#waiting.length && this.#free()) {
      const x = this.#waiting.shift()
      x.resolve(this.#send(x.config, x.values))
    }

    if (this.#after && !this.#active && !this.#waiting.length) {
      const fn = this.#after
      this.#after = null
      fn()
    }
  }
}

export class Client extends Session {
  #root
  #connected = false

  constructor(options) {
    const config = parse(options)
    super(config)
    this.#root = open(config, {
      max: 1,
      idle_timeout: null,
      onclose: (id, error) => (lost(error) && raise(this, cause(error)), this.emit('end')),
      onnotify: (channel, payload, processId) => this.emit('notification', { channel, payload, processId }),
      onnotice: x => this.emit('notice', x)
    })
  }

  connect(callback) {
    callbacks(callback)
    if (this.#connected)
      return Promise.reject(new Error('Client has already been connected. You cannot reuse a client.'))

    this.#connected = true
    return this.#root.reserve().then(
      sql => (this[attach](sql), this),
      error => (this.#root.end({ timeout: 0 }), chained(error))
    )
  }

  async end(callback) {
    callbacks(callback)
    await new Promise(r => this[settled](r))
    await this.#root.end({ timeout: 0 })
  }
}

export class Pool extends EventEmitter {
  #sql
  #options
  #clients = new WeakMap()
  #out = new WeakSet()

  constructor(options) {
    super()
    const config = this.#options = parse(options)
    this.ending = this.ended = false
    this.options = Object.defineProperty({ ...options, max: config.max || config.poolSize || 10 }, 'password', { enumerable: false })
    this.#sql = open(config, {
      max: this.options.max,
      min: config.min || 0,
      idle_timeout: (config.idleTimeoutMillis === undefined ? 10000 : config.idleTimeoutMillis) / 1000,
      onconnect: sql => this.#connected(sql),
      onclose: (id, error, state) => this.#closed(error, this.#clients.get(state)),
      onnotify: (channel, payload, processId, state) => this.#tell(state, 'notification', { channel, payload, processId }),
      onnotice: (x, state) => this.#tell(state, 'notice', x)
    })
  }

  get totalCount() {
    const { connections, opening } = this.#sql.stats
    return connections + opening
  }

  get idleCount() {
    return this.#sql.stats.idle
  }

  get waitingCount() {
    return this.#sql.stats.waiting
  }

  query(config, values, callback) {
    check(config, values, callback)
    try {
      return send(this.#sql, this.#options, config, values)
    } catch (error) {
      return Promise.reject(error)
    }
  }

  connect(callback) {
    callbacks(callback)
    return this.#sql.reserve().then(sql => this.#acquired(sql), chained)
  }

  end(callback) {
    callbacks(callback)
    if (this.ending)
      return Promise.reject(new Error('Called end on pool more than once'))

    this.ending = true
    return this.#sql.end().then(() => { this.ended = true })
  }

  // The same connection always has the same client, as in pg
  #client(sql) {
    let client = this.#clients.get(sql.state)
    client || this.#clients.set(sql.state, client = new Session(this.#options))
    client[attach](sql)
    return client
  }

  #connected(sql) {
    return this.#options.onConnect
      ? Promise.resolve(this.#options.onConnect(this.#client(sql))).then(() => this.#announce(sql))
      : this.#announce(sql)
  }

  #announce(sql) {
    if (!this.listenerCount('connect'))
      return

    const client = this.#client(sql)
    client[eager] = true
    this.emit('connect', client)
    client[eager] = false
  }

  #acquired(sql) {
    const client = this.#client(sql)
    let released = false

    this.#out.add(client)
    client.release = error => {
      if (released)
        throw new Error('Release called on client which has already been released to the pool.')

      released = true
      this.#out.delete(client)
      this.emit('release', error, client)
      error
        ? sql.release(true)
        : client[settled](() => sql.release())
    }
    this.emit('acquire', client)
    return client
  }

  #closed(error, client) {
    if (lost(error))
      client && this.#out.has(client) ? raise(client, cause(error)) : raise(this, cause(error), client)

    client && client.emit('end')
    this.emit('remove', client)
  }

  #tell(state, event, x) {
    const client = this.#clients.get(state)
    client && client.emit(event, x)
  }
}

function lost(error) {
  return error.code !== 'CONNECTION_DESTROYED'
}

function cause(error) {
  return error.cause && error.cause.severity ? error.cause : error
}

// An error event without a listener would end the process
function raise(emitter, ...xs) {
  emitter.listenerCount('error') && emitter.emit('error', ...xs)
}

function open(x, options) {
  const timeout = x.connectionTimeoutMillis ? x.connectionTimeoutMillis / 1000 : undefined
      , connection = {}

  process.env.PGOPTIONS && (connection.options = process.env.PGOPTIONS)
  ;['application_name', 'options', 'statement_timeout', 'lock_timeout', 'idle_in_transaction_session_timeout'].forEach(k =>
    x[k] && (connection[k] = x[k])
  )
  connection.application_name || (x.fallback_application_name && (connection.application_name = x.fallback_application_name))

  return postgres({
    host: x.host,
    port: x.port,
    user: x.user,
    password: x.password,
    database: x.database,
    ssl: secure(x),
    sslnegotiation: x.sslnegotiation,
    channel_binding: x.enableChannelBinding === false ? 'disable' : undefined,
    keep_alive: x.keepAlive === false ? 0 : x.keepAliveInitialDelayMillis ? x.keepAliveInitialDelayMillis / 1000 : undefined,
    socket: x.stream && (({ path }, host, port) => connect(typeof x.stream === 'function' ? x.stream(x) : x.stream, path ? [path] : [port, host])),
    connect_timeout: timeout,
    queue_timeout: timeout || 0,
    max_lifetime: x.maxLifetimeSeconds || null,
    max_pipeline: x.pipeline ? 100 : 1,
    unref_sockets: !!x.allowExitOnIdle,
    prepare: true,
    fetch_types: false,
    no_subscribe: true,
    shared_types: known,
    connection,
    ...options
  })
}

// pg gives a stream that is still to connect
function connect(stream, target) {
  return new Promise((resolve, reject) => {
    stream.once('error', reject)
    stream.once('connect', () => (stream.off('error', reject), resolve(stream)))
    stream.setNoDelay && stream.setNoDelay(true)
    stream.connect(...target)
  })
}

// As in pg, every sslmode but disable and no-verify verifies the certificate
function secure(x) {
  const files = {}
  Object.entries({ cert: x.sslcert, key: x.sslkey, ca: x.sslrootcert }).forEach(([k, path]) =>
    path && (files[k] = fs.readFileSync(path, 'utf8'))
  )

  const wanted = Object.keys(files).length > 0 || x.sslnegotiation === 'direct'
      , mode = x.sslmode || (x.ssl !== undefined ? x.ssl : process.env.PGSSLMODE || wanted)

  if (!mode || mode === 'disable' || mode === '0' || mode === 'false')
    return false

  if (typeof mode === 'object')
    return mode

  if (x.uselibpqcompat === 'true' && ['prefer', 'require', 'verify-ca'].includes(mode)) {
    if (files.ca && mode !== 'prefer')
      return { ...files, checkServerIdentity: () => undefined }
    if (mode !== 'verify-ca')
      return { ...files, rejectUnauthorized: false }
  }

  return mode === 'no-verify' ? { ...files, rejectUnauthorized: false } : files
}

function parse(options) {
  const given = typeof options === 'string' ? { connectionString: options } : options || {}
      , x = given.connectionString ? { ...given, ...parseUrl(given.connectionString) } : { ...given }
      , unused = ignored.filter(k => x[k] && x[k] !== Infinity && !(k === 'client_encoding' && /^(utf-?8|unicode)$/i.test(x[k])))

  Object.keys(defaults).forEach(k =>
    x[k] === undefined && !process.env['PG' + k.toUpperCase()] && (x[k] = defaults[k])
  )
  x.names = new Map()
  unused.length && process.emitWarning('postgres/pg ignores the options ' + unused.join(', '), { code: 'POSTGRES_PG_IGNORED' })
  return x
}

function parseUrl(x) {
  if (x[0] === '/') {
    const [host, database] = x.split(' ')
    return { host, database }
  }

  const empty = /^[^/]*\/\/[^/]*@\//.test(x)
      , url = new URL(empty ? x.replace('@/', '@empty/') : x, 'postgres://base')
      , query = Object.fromEntries(url.searchParams)

  const socket = url.protocol === 'socket:'
  return {
    ...query,
    host: socket ? decode(url.pathname) : query.host || (empty ? '' : decode(url.hostname).replace(/^\[(.+)\]$/, '$1')) || undefined,
    port: +(query.port || url.port) || undefined,
    user: query.user || decode(url.username) || undefined,
    password: query.password || decode(url.password) || undefined,
    database: (socket ? query.db : decode(url.pathname.slice(1))) || undefined
  }
}

function decode(x) {
  try {
    return decodeURIComponent(x)
  } catch (_) {
    return x
  }
}

export function escapeIdentifier(x) {
  return '"' + x.replace(/"/g, '""') + '"'
}

export function escapeLiteral(x) {
  return (x.includes('\\') ? ' E' : '') + '\'' + x.replace(/'/g, '\'\'').replace(/\\/g, '\\\\') + '\''
}

export { PostgresError as DatabaseError }

export default { Pool, Client, types, defaults, DatabaseError: PostgresError, escapeIdentifier, escapeLiteral }
