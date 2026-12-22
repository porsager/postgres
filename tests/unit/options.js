import { t } from '../test.js'
import fs from 'fs'
import { fileURLToPath } from 'url'
import postgres from '../../src/index.js'

const parsed = (url, o) => {
  const x = postgres(url, { max: 1, ...o }).options
  return JSON.stringify([x.host, x.port, x.user, x.pass, x.database, x.path || null])
}

t('A bracketed IPv6 host in a url (#1232)', async() => [
  JSON.stringify([['::1'], [5433], 'u', 'p', 'db', null]),
  parsed('postgres://u:p@[::1]:5433/db')
])

t('Several bracketed IPv6 hosts with ports in a url (#1232)', async() => [
  JSON.stringify([['::1', '2001:db8::1'], [1, 5432], 'u', 'p', 'db', null]),
  parsed('postgres://u:p@[::1]:1,[2001:db8::1]/db')
])

t('A percent-encoded socket directory as the host of a url (#1057)', async() => [
  JSON.stringify([['/var/run/postgresql'], [5433], 'u', '', 'db', '/var/run/postgresql/.s.PGSQL.5433']),
  parsed('postgres://u@%2Fvar%2Frun%2Fpostgresql:5433/db')
])

t('A port option overrides the URL port for a Unix socket', async() => [
  JSON.stringify([['/tmp'], [5434], 'u', '', 'db', '/tmp/.s.PGSQL.5434']),
  parsed('postgres://u@%2Ftmp:5433/db', { port: 5434 })
])

t('A port query parameter overrides the URL port for a Unix socket', async() => [
  JSON.stringify([['/tmp'], [5434], 'u', '', 'db', '/tmp/.s.PGSQL.5434']),
  parsed('postgres://u@%2Ftmp:5433/db?port=5434')
])

t('A port array supplies the first resolved port for a Unix socket', async() => [
  JSON.stringify([['/tmp', 'h'], [5434, 5435], 'u', '', 'db', '/tmp/.s.PGSQL.5434']),
  parsed('postgres://u@%2Ftmp:5433,h:5432/db', { port: [5434, 5435] })
])

t('An empty port array keeps the URL port for a Unix socket', async() => [
  JSON.stringify([['/tmp'], [], 'u', '', 'db', '/tmp/.s.PGSQL.5433']),
  parsed('postgres://u@%2Ftmp:5433/db', { port: [] })
])

t('A host in the query of a url, as libpq reads it (#984)', async() => [
  JSON.stringify([['/run/postgresql'], [5432], 'u', '', 'db', '/run/postgresql/.s.PGSQL.5432']),
  parsed('postgres://u@localhost/db?host=/run/postgresql')
])

t('A url with no host and a host in its query (#984)', async() => [
  JSON.stringify([['/run/postgresql'], [5432], 'u', '', 'db', '/run/postgresql/.s.PGSQL.5432']),
  parsed('postgres:///db?host=/run/postgresql', { user: 'u' })
])

t('A password with characters that are not percent-encoded is used as written (#735, #890)', async() => [
  JSON.stringify([['h'], [5432], 'u', 'p@ss#w%rd\\x', 'db', null]),
  parsed('postgres://u:p@ss#w%rd\\x@h/db')
])

t('A percent-encoded password is decoded (#735)', async() => [
  JSON.stringify([['h'], [5432], 'u', 'p%ss#w@rd', 'db', null]),
  parsed('postgres://u:p%25ss%23w%40rd@h/db')
])

t('sslrootcert=system verifies and is not sent to the server', async() => {
  const { ssl, connection } = postgres('postgres://h/db?sslrootcert=system', { max: 1 }).options
  return ['verify-full,false', ssl + ',' + ('sslrootcert' in connection)]
})

t('sslrootcert with a file uses it as the CA, with the server name only for verify-full', async() => {
  const file = fileURLToPath(new URL('../copy.csv', import.meta.url))
      , url = 'postgres://h/db?sslrootcert=' + file
      , full = postgres(url + '&sslmode=verify-full', { max: 1 }).options
      , ca = postgres(url + '&sslmode=verify-ca', { max: 1 }).options
      , none = postgres(url, { max: 1 }).options
  return [
    'true,false,false,true,true',
    [
      full.ssl.ca.equals(fs.readFileSync(file)),
      'checkServerIdentity' in full.ssl,
      'sslrootcert' in full.connection,
      typeof ca.ssl.checkServerIdentity === 'function',
      typeof none.ssl.checkServerIdentity === 'function'
    ].join()
  ]
})

t('ssl true keeps the full check with sslrootcert in the url', async() => {
  const url = 'postgres://h/db?sslrootcert=' + fileURLToPath(new URL('../copy.csv', import.meta.url))
      , option = postgres(url, { max: 1, ssl: true }).options.ssl
      , query = postgres(url + '&ssl=true', { max: 1 }).options.ssl
  return ['false,false,false,false', [
    'checkServerIdentity' in option,
    'rejectUnauthorized' in option,
    'checkServerIdentity' in query,
    'rejectUnauthorized' in query
  ].join()]
})

t('sslmode=disable wins over sslrootcert', async() => [
  false,
  postgres('postgres://h/db?sslmode=disable&sslrootcert=' + fileURLToPath(new URL('../copy.csv', import.meta.url)), { max: 1 }).options.ssl
])

t('Hosts with ports in the host option, as in v3', async() => [
  JSON.stringify([['a', 'b'], [1, 2], 'u', '', 'db', null]),
  parsed(undefined, { host: 'a:1,b:2', user: 'u', database: 'db' })
])

t('A port option applies to every host', async() => [
  JSON.stringify([['a', 'b'], [7, 7], 'u', '', 'db', null]),
  parsed('postgres://u@a:1,b:2/db', { port: 7 })
])

t('A port list in the query of a url gives one port per host', async() => [
  JSON.stringify([['a', 'b'], [5433, 5434], 'u', '', 'db', null]),
  parsed('postgres://u@/db?host=a,b&port=5433,5434')
])

t('A port list in PGPORT gives one port per host', async() => {
  const before = process.env.PGPORT
  process.env.PGPORT = '5433,5434'
  try {
    return [
      JSON.stringify([['a', 'b'], [5433, 5434], 'u', '', 'db', null]),
      parsed('postgres://u@a,b/db')
    ]
  } finally {
    if (before === undefined)
      delete process.env.PGPORT
    else
      process.env.PGPORT = before
  }
})

t('A port list that does not match the hosts throws', async() => {
  let error
  try {
    postgres('postgres://u@/db?host=a,b,c&port=5433,5434', { max: 1 })
  } catch (e) {
    error = e.message
  }
  return ['could not match 2 port numbers to 3 hosts', error]
})

t('user, password and dbname in the query of a url, as libpq reads them', async() => {
  const url = 'postgres:///?host=/tmp&user=u&password=p%40ss&dbname=db'
  return [
    JSON.stringify([['/tmp'], [5432], 'u', 'p@ss', 'db', '/tmp/.s.PGSQL.5432']) + ' application_name',
    parsed(url) + ' ' + Object.keys(postgres(url, { max: 1 }).options.connection)
  ]
})

t('user, password and dbname in the query override the rest of a url', async() => [
  JSON.stringify([['h'], [5432], 'b', 'q', 'two', null]),
  parsed('postgres://a:p@h/one?user=b&password=q&dbname=two')
])

t('Options override user, password and dbname in the query of a url', async() => [
  JSON.stringify([['h'], [5432], 'o', 'op', 'odb', null]),
  parsed('postgres://h?user=u&password=p&dbname=d', { user: 'o', password: 'op', database: 'odb' })
])

t('disable and false in the query of a url turn an option off', async() => {
  const x = postgres('postgres://u@h/db?prepare=false&ssl=disable&fetch_types=false', { max: 1 }).options
  return ['false false false', [x.prepare, x.ssl, x.fetch_types].join(' ')]
})

t('An unsupported target_session_attrs throws', async() => [
  'target_session_attrs nope is not supported',
  (() => { try { postgres({ target_session_attrs: 'nope' }) } catch (e) { return e.message } })()
])

t('target_session_attrs any is no requirement, and overrides the url and PGTARGETSESSIONATTRS', async() => {
  const before = process.env.PGTARGETSESSIONATTRS
      , attrs = (env, url, options) => {
        process.env.PGTARGETSESSIONATTRS = env
        return postgres(url, { max: 1, ...options }).options.target_session_attrs
      }
  try {
    return [
      'null null null primary',
      [
        attrs('any', 'postgres://u@h/db'),
        attrs('primary', 'postgres://u@h/db?target_session_attrs=any'),
        attrs('primary', 'postgres://u@h/db?target_session_attrs=standby', { target_session_attrs: 'any' }),
        attrs('any', 'postgres://u@h/db?target_session_attrs=primary')
      ].map(String).join(' ')
    ]
  } finally {
    if (before === undefined)
      delete process.env.PGTARGETSESSIONATTRS
    else
      process.env.PGTARGETSESSIONATTRS = before
  }
})

t('sql.array() is removed, and says so', async() => [
  'ARRAY_REMOVED',
  (() => { try { postgres({ max: 1 }).array([1]) } catch (e) { return e.code } })()
])

t('PGSSLMODE is kept with sslrootcert in the url', async() => {
  const before = process.env.PGSSLMODE
      , url = 'postgres://h/db?sslrootcert=' + fileURLToPath(new URL('../copy.csv', import.meta.url))

  process.env.PGSSLMODE = 'verify-full'
  const full = postgres(url, { max: 1 }).options.ssl
  process.env.PGSSLMODE = 'disable'
  const plain = postgres(url, { max: 1 }).options.ssl
  before === undefined ? delete process.env.PGSSLMODE : process.env.PGSSLMODE = before

  return ['undefined,false', typeof full.checkServerIdentity + ',' + plain]
})

t('PGSSLMODE sets ssl, and a url or an option comes first', async() => {
  const before = process.env.PGSSLMODE
  process.env.PGSSLMODE = 'verify-full'
  const modes = [
    postgres({ max: 1 }).options.ssl,
    postgres('postgres://h/db?sslmode=require', { max: 1 }).options.ssl,
    postgres({ max: 1, ssl: 'prefer' }).options.ssl
  ]
  before === undefined ? delete process.env.PGSSLMODE : process.env.PGSSLMODE = before
  return ['verify-full,require,prefer', modes.join()]
})

t('require_auth from options, the url and PGREQUIREAUTH, as libpq reads it', async() => {
  const before = process.env.PGREQUIREAUTH
  process.env.PGREQUIREAUTH = 'md5'
  const read = [
    postgres({ max: 1 }).options.require_auth,
    postgres('postgres://u@h/db?require_auth=scram-sha-256,none', { max: 1 }).options.require_auth,
    postgres({ max: 1, require_auth: '!password' }).options.require_auth,
    postgres('postgres://u@h/db?require_auth=md5', { max: 1 }).options.connection.require_auth
  ]
  before === undefined ? delete process.env.PGREQUIREAUTH : process.env.PGREQUIREAUTH = before
  const invalid = ['kerberos', 'md5,!password'].map(x => { try { postgres({ require_auth: x }) } catch (e) { return e.message } })
  return ['md5|scram-sha-256,none|!password||require_auth kerberos is not supported|require_auth md5,!password is not supported', read.concat(invalid).join('|')]
})

t('channel_binding from options, the url and PGCHANNELBINDING, as libpq reads it', async() => {
  const before = process.env.PGCHANNELBINDING
  process.env.PGCHANNELBINDING = 'disable'
  const read = [
    postgres({ max: 1 }).options.channel_binding,
    postgres('postgres://u@h/db?channel_binding=require', { max: 1 }).options.channel_binding,
    postgres({ max: 1, channel_binding: 'prefer' }).options.channel_binding,
    postgres('postgres://u@h/db?channel_binding=require', { max: 1 }).options.connection.channel_binding
  ]
  before === undefined ? delete process.env.PGCHANNELBINDING : process.env.PGCHANNELBINDING = before
  const invalid = (() => { try { postgres({ channel_binding: 'yes' }) } catch (e) { return e.message } })()
  return ['disable,require,prefer, channel_binding yes is not supported', read.join() + ' ' + invalid]
})

t('The scheduler is on by default, and off with scheduler: false, scheduler=false in the url, or max: 1', async() => [
  'true false false false',
  [
    postgres({ max: 2 }).options.scheduler,
    postgres({ max: 2, scheduler: false }).options.scheduler,
    postgres('postgres://u@h/db?scheduler=false', { max: 2 }).options.scheduler,
    postgres({ max: 1 }).options.scheduler
  ].join(' ')
])

t('max from the url or PGMAX is numeric and disables the scheduler at one', async() => {
  const before = process.env.PGMAX
  try {
    process.env.PGMAX = '3'
    const env = postgres().options
        , url = postgres('postgres://u@h/db?max=1').options
        , option = postgres('postgres://u@h/db?max=1', { max: 2 }).options
    process.env.PGMAX = '1'
    const single = postgres().options
    return [
      '[[3,true],[1,false],[2,true],[1,false]]',
      JSON.stringify([env, url, option, single].map(x => [x.max, x.scheduler]))
    ]
  } finally {
    before === undefined ? delete process.env.PGMAX : process.env.PGMAX = before
  }
})

t('disable and false in PG environment variables turn an option off', async() => {
  const keys = ['PGPREPARE', 'PGFETCH_TYPES', 'PGSCHEDULER', 'PGSSLMODE']
      , before = Object.fromEntries(keys.map(k => [k, process.env[k]]))
  try {
    process.env.PGPREPARE = 'false'
    process.env.PGFETCH_TYPES = 'false'
    process.env.PGSCHEDULER = 'false'
    process.env.PGSSLMODE = 'disable'
    const x = postgres({ max: 2 }).options
    return [
      '[false,false,false,false]',
      JSON.stringify([x.prepare, x.fetch_types, x.scheduler, x.ssl])
    ]
  } finally {
    keys.forEach(k => before[k] === undefined ? delete process.env[k] : process.env[k] = before[k])
  }
})

t('A connection option wins over the same parameter in the query of a url', async() => {
  const x = postgres('postgres://u@h/db?application_name=url&statement_timeout=1000&search_path=a', {
    connection: { application_name: 'option', statement_timeout: 5000, search_path: undefined }
  }).options.connection
  return ['option 5000 a', [x.application_name, x.statement_timeout, x.search_path].join(' ')]
})
