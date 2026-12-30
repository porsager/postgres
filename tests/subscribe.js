import { t } from './test.js'
import { postgres, delay } from './setup.js'

t('subscribe', { timeout: 10 }, async() => {
  const sql = postgres({
    database: 'postgres_js_test',
    publications: 'alltables'
  })

  await sql.unsafe('drop publication if exists alltables; create publication alltables for all tables')

  const result = []

  const { unsubscribe } = await sql.subscribe('*', (row, { command, old }) => {
    result.push(command, row.name, row.id, old && old.name, old && old.id)
  })

  await sql`
    create table test (
      id serial primary key,
      name text
    )
  `

  await sql`alter table test replica identity default`
  await sql`insert into test (name) values ('Murray')`
  await sql`update test set name = 'Rothbard'`
  await sql`update test set id = 2`
  await sql`delete from test`
  await sql`alter table test replica identity full`
  await sql`insert into test (name) values ('Murray')`
  await sql`update test set name = 'Rothbard'`
  await sql`delete from test`
  await until(() => result.length === 35)
  await unsubscribe()
  await sql`insert into test (name) values ('Oh noes')`
  await delay(50)
  return [
    'insert,Murray,1,,,update,Rothbard,1,,,update,Rothbard,2,,1,delete,,2,,,insert,Murray,2,,,update,Rothbard,2,Murray,2,delete,Rothbard,2,,',
    result.join(','),
    await sql`drop table test`,
    await sql`drop publication alltables`,
    await sql.end()
  ]
})

t('subscribe with transform', { timeout: 10 }, async() => {
  const sql = postgres({
    transform: {
      column: {
        from: postgres.toCamel,
        to: postgres.fromCamel
      }
    },
    database: 'postgres_js_test',
    publications: 'alltables'
  })

  await sql.unsafe('drop publication if exists alltables; create publication alltables for all tables')

  const result = []

  const { unsubscribe } = await sql.subscribe('*', (row, { command, old }) =>
    result.push(command, row.nameInCamel || row.id, old && old.nameInCamel)
  )

  await sql`
    create table test (
      id serial primary key,
      name_in_camel text
    )
  `

  await sql`insert into test (name_in_camel) values ('Murray')`
  await sql`update test set name_in_camel = 'Rothbard'`
  await sql`delete from test`
  await sql`alter table test replica identity full`
  await sql`insert into test (name_in_camel) values ('Murray')`
  await sql`update test set name_in_camel = 'Rothbard'`
  await sql`delete from test`
  await until(() => result.length === 18)
  await unsubscribe()
  await sql`insert into test (name_in_camel) values ('Oh noes')`
  await delay(50)
  return [
    'insert,Murray,,update,Rothbard,,delete,1,,insert,Murray,,update,Rothbard,Murray,delete,Rothbard,',
    result.join(','),
    await sql`drop table test`,
    await sql`drop publication alltables`,
    await sql.end()
  ]
})

t('subscribe reconnects and calls onsubscribe', { timeout: 10 }, async() => {
  const sql = postgres({
    database: 'postgres_js_test',
    publications: 'alltables',
    fetch_types: false
  })

  await sql.unsafe('drop publication if exists alltables; create publication alltables for all tables')

  const result = []
      , errors = []
      , state = () => JSON.stringify({ onsubscribes, result, errors })
  let onsubscribes = 0

  const { unsubscribe, sql: subscribeSql } = await sql.subscribe(
    '*',
    (row, { command, old }) => result.push(command, row.name || row.id, old && old.name),
    () => onsubscribes++,
    error => errors.push(error.code || error.message)
  )

  await sql`
    create table test (
      id serial primary key,
      name text
    )
  `

  await sql`insert into test (name) values ('Murray')`
  await until(() => result.length === 3, 5000, state)
  await subscribeSql.close()
  await until(() => onsubscribes === 2, 5000, state)
  await sql`delete from test`
  await until(() => result.length === 6, 5000, state)
  await unsubscribe()
  return [
    '2insert,Murray,,delete,1,',
    onsubscribes + result.join(','),
    await sql`drop table test`,
    await sql`drop publication alltables`,
    await sql.end()
  ]
})

const until = async(fn, ms = 5000, state) => {
  const start = Date.now()
  while (!fn()) {
    if (Date.now() - start > ms)
      throw new Error('Timed out waiting for ' + fn + (state ? ' with ' + state() : ''))
    await delay(10)
  }
}

async function replicating(name) {
  const sql = postgres({ database: 'postgres_js_test', publications: 'alltables', max: 1 })
  await sql`drop table if exists test`
  await sql`drop publication if exists alltables`
  await sql`select pg_drop_replication_slot(slot_name) from pg_replication_slots where slot_name like 'postgresjs_%' and not active`
  await sql.unsafe('create publication alltables for all tables')
  await sql`create table test (id serial primary key, name text)`
  return {
    sql,
    async done(...slots) {
      await sql`drop table test`
      await sql`drop publication alltables`
      for (const slot of slots)
        await sql`select pg_drop_replication_slot(slot_name) from pg_replication_slots where slot_name = ${ slot }`
      await sql.end()
    },
    replica: () => postgres({ database: 'postgres_js_test', publications: 'alltables', slot: name })
  }
}

t('subscribe with an uppercase command', { timeout: 10 }, async() => {
  const { sql, done } = await replicating()
      , seen = []

  const { unsubscribe } = await sql.subscribe('INSERT:test', row => seen.push(row.name))
  await sql`insert into test (name) values ('a')`
  await until(() => seen.length === 1)
  await unsubscribe()

  return ['a', seen.join(), await done()]
})

t('subscribe to a table whose name starts with a command', { timeout: 10 }, async() => {
  const { sql, done } = await replicating()
      , seen = []

  await sql`drop table if exists deleted_test`
  await sql`create table deleted_test (id serial primary key, name text)`
  const all = await sql.subscribe('deleted_test', (row, { command }) => seen.push(command + ' ' + row.name))
  const one = await sql.subscribe('deleted_test=2', (row, { command }) => seen.push(command + ' row ' + row.id))
  await sql`insert into deleted_test (name) values ('a')`
  await sql`insert into deleted_test (name) values ('b')`
  await until(() => seen.length === 3)
  await all.unsubscribe()
  await one.unsubscribe()

  await sql`drop table deleted_test`
  return ['insert a,insert b,insert row 2', seen.join(), await done()]
})

t('subscribe to a table with a one letter name', { timeout: 10 }, async() => {
  const { sql, done } = await replicating()
      , seen = []

  await sql`drop table if exists t`
  await sql`create table t (id text primary key)`
  const all = await sql.subscribe('insert:t', row => seen.push(row.id))
  const one = await sql.subscribe('insert:t=a.b', row => seen.push('row ' + row.id))
  await sql`insert into t values ('a')`
  await sql`insert into t values ('a.b')`
  await until(() => seen.length === 3)
  await all.unsubscribe()
  await one.unsubscribe()

  await sql`drop table t`
  return ['a,a.b,row a.b', seen.join(), await done()]
})

t('unsubscribing twice keeps a later subscription to the same event', { timeout: 10 }, async() => {
  const { sql, done } = await replicating()
      , seen = []

  const first = await sql.subscribe('insert:test', row => seen.push('first ' + row.name))
  await first.unsubscribe()
  const second = await sql.subscribe('insert:test', row => seen.push('second ' + row.name))
  const all = await sql.subscribe('insert', row => seen.push('all ' + row.name))
  await first.unsubscribe()
  await sql`insert into test (name) values ('a')`
  await until(() => seen.includes('all a'))
  await second.unsubscribe()
  await sql`insert into test (name) values ('b')`
  await until(() => seen.includes('all b'))
  await all.unsubscribe()

  return ['all a,second a,all b', seen.join(), await done()]
})

t('subscribe with a persistent slot resumes where it left off', { timeout: 10 }, async() => {
  const { sql, done, replica } = await replicating('postgresjs_resume')
      , seen = []

  const first = replica()
  await first.subscribe('insert:test', row => seen.push(row.name))
  await sql`insert into test (name) values ('a')`
  await until(() => seen.length === 1)
  await first.end()

  await sql`insert into test (name) values ('b')`
  await sql`insert into test (name) values ('c')`

  const second = replica()
  await second.subscribe('insert:test', row => seen.push(row.name))
  await until(() => seen.length === 3)
  await delay(50)
  await second.end()

  const [slot] = await sql`select temporary, active from pg_replication_slots where slot_name = 'postgresjs_resume'`
  return ['a,b,c false false', seen.join() + ' ' + slot.temporary + ' ' + slot.active, await done('postgresjs_resume')]
})

t('subscribe with a persistent slot runs async handlers in commit order', { timeout: 10 }, async() => {
  const { sql, done, replica } = await replicating('postgresjs_order')
      , seen = []
      , sub = replica()

  await sub.subscribe('insert:test', async row => {
    await delay(Math.random() * 20)
    seen.push(row.id)
  })
  for (let i = 0; i < 10; i++)
    await sql`insert into test (name) values (${ 'x' + i })`
  await until(() => seen.length === 10)
  await sub.end()
  return ['1,2,3,4,5,6,7,8,9,10', seen.join(), await done('postgresjs_order')]
})

t('subscribe with a persistent slot delivers a failed transaction again', { timeout: 10 }, async() => {
  const { sql, done, replica } = await replicating('postgresjs_retry')
      , seen = []
      , errors = []
      , sub = replica()
  let fails = 1

  await sub.subscribe('insert:test', async row => {
    seen.push(row.name)
    if (row.name === 'a' && fails-- > 0)
      throw new Error('not yet')
  }, () => {}, error => errors.push(error.message))
  await sql`insert into test (name) values ('a')`
  await sql`insert into test (name) values ('b')`
  await until(() => seen.join() === 'a,a,b', 6000)
  await delay(50)
  await sub.end()
  return ['a,a,b not yet', seen.join() + ' ' + errors.join(), await done('postgresjs_retry')]
})

t('subscribe with a persistent slot delivers a change again that a type parser failed to read', { timeout: 10 }, async() => {
  const { sql, done } = await replicating('postgresjs_parse')
      , seen = []
      , errors = []
  let fails = 1

  const sub = postgres({
    database: 'postgres_js_test',
    publications: 'alltables',
    slot: 'postgresjs_parse',
    types: {
      text: {
        to: 25,
        from: [25],
        serialize: x => x,
        parse: x => {
          if (x === 'b' && fails-- > 0)
            throw new Error('not yet')
          return x
        }
      }
    }
  })

  try {
    await sub.subscribe('insert:test', row => seen.push(row.name), () => {}, error => errors.push(error.message))
    await sql`insert into test (name) values ('a')`
    await until(() => seen.length === 1)
    await sql`insert into test (name) values ('b')`
    await sql`insert into test (name) values ('c')`
    await until(() => seen.includes('c'))
    await delay(50)
  } finally {
    await sub.end()
    await done('postgresjs_parse')
  }
  return ['a,b,c not yet', seen.join() + ' ' + errors.join()]
})

t('subscribe reports a change that a transform failed to read and goes on with the next', { timeout: 10 }, async() => {
  const { sql, done } = await replicating()
      , seen = []
      , errors = []
      , sub = postgres({
        database: 'postgres_js_test',
        publications: 'alltables',
        transform: { row: { from: row => ({ name: row.name.toUpperCase() }) } }
      })

  try {
    await sub.subscribe('insert:test', row => seen.push(row.name), () => {}, error => errors.push(error.name))
    await sql`insert into test (name) values ('a'), (null), ('c')`
    await until(() => seen.includes('C'))
  } finally {
    await sub.end()
    await done()
  }
  return ['A,C TypeError', seen.join() + ' ' + errors.join()]
})

t('subscribe with a persistent slot goes on after a change it fails to read that no subscriber gets', { timeout: 10 }, async() => {
  const { sql, done } = await replicating('postgresjs_other')
      , seen = []
      , errors = []
      , sub = postgres({
        database: 'postgres_js_test',
        publications: 'alltables',
        slot: 'postgresjs_other',
        transform: { row: { from: row => ({ name: row.name.toUpperCase() }) } }
      })

  try {
    await sql`create table test_other (name text)`
    await sub.subscribe('insert:test', row => seen.push(row.name), () => {}, error => errors.push(error.name))
    await sql`insert into test (name) values ('a')`
    await sub.subscribe('test_other=1', () => seen.push('other'))
    await sql`insert into test_other (name) values (null)`
    await sql`insert into test (name) values ('b')`
    await until(() => seen.includes('B'))
    await delay(50)
  } finally {
    await sub.end()
    await sql`drop table if exists test_other`
    await done('postgresjs_other')
  }
  return ['A,B ', seen.join() + ' ' + errors.join()]
})

t('subscribe with a persistent slot goes on when a column transform fails and no subscriber gets the change', { timeout: 10 }, async() => {
  const { sql, done } = await replicating('postgresjs_column')
      , seen = []
      , errors = []
      , sub = postgres({
        database: 'postgres_js_test',
        publications: 'alltables',
        slot: 'postgresjs_column',
        transform: {
          column: {
            from: x => {
              if (x === 'edge')
                throw new Error('column')
              return x
            }
          }
        }
      })

  try {
    await sql`create table test_other (edge text)`
    await sql`insert into test (name) values ('a')`
    await sub.subscribe('test_other=1', () => seen.push('other'))
    await sub.subscribe('delete', (row, { relation }) => seen.push(relation.table), () => {}, error => errors.push(error.message))
    await sql`insert into test_other (edge) values ('b')`
    await sql`alter table test_other add primary key (edge)`
    await sql`truncate test_other`
    await sql`delete from test`
    await until(() => seen.length === 1)
    await delay(50)
  } finally {
    await sub.end()
    await sql`drop table if exists test_other`
    await done('postgresjs_column')
  }
  return ['test ', seen.join() + ' ' + errors.join()]
})

t('subscribe reads the columns of a table again after a column transform failed', { timeout: 10 }, async() => {
  const { sql, done } = await replicating()
      , seen = []
  let fails = 2

  const sub = postgres({
    database: 'postgres_js_test',
    publications: 'alltables',
    transform: {
      column: {
        from: x => {
          if (x === 'name' && fails-- > 0)
            throw new Error('not yet')
          return x
        }
      }
    }
  })

  try {
    await sub.subscribe('insert:test', row => seen.push(row.name), () => {}, error => seen.push(error.message))
    await sql`insert into test (name) values ('a'), ('b'), ('c')`
    await until(() => seen.includes('c'))
  } finally {
    await sub.end()
    await done()
  }
  return ['not yet,b,c', seen.join()]
})

t('subscribe reads the columns of a truncated table again after a column transform failed', { timeout: 10 }, async() => {
  const { sql, done } = await replicating()
      , seen = []
  let fails = 2

  const sub = postgres({
    database: 'postgres_js_test',
    publications: 'alltables',
    transform: {
      column: {
        from: x => {
          if (x === 'name' && fails-- > 0)
            throw new Error('not yet')
          return x.toUpperCase()
        }
      }
    }
  })

  try {
    await sub.subscribe(
      'truncate:test',
      (_, { relation }) => seen.push(relation.columns.map(x => x.name).join(' ')),
      () => {},
      error => seen.push(error.message)
    )
    await sql`truncate test`
    await sql`truncate test`
    await until(() => seen.length === 2)
  } finally {
    await sub.end()
    await done()
  }
  return ['not yet,ID NAME', seen.join()]
})

t('subscribe with a persistent slot delivers a failed transaction again when more changes wait to be read', { timeout: 10 }, async() => {
  const { sql, done, replica } = await replicating('postgresjs_paused')
      , seen = new Set()
      , errors = []
      , sub = replica()
  let fails = 3

  try {
    await sub.subscribe('insert:test', async({ id }) => {
      id === 1 && await delay(50)
      if (id === 2 && fails-- > 0)
        throw new Error('not yet')
      seen.add(id)
    }, () => {}, error => errors.push(error.message))
    await sql`insert into test (name) select repeat('x', 8000) from generate_series(1, 2000)`
    await until(() => seen.size === 2000)
  } finally {
    await Promise.race([sub.end(), delay(1000)])
    await done('postgresjs_paused')
  }
  return ['2000 not yet,not yet,not yet', seen.size + ' ' + errors.join()]
})

t('subscribe confirms the slot only as far as handlers have finished', { timeout: 10 }, async() => {
  const { sql, done, replica } = await replicating('postgresjs_confirm')
      , sub = replica()
  let release
    , calls = 0
  const blocked = new Promise(r => release = r)

  await sub.subscribe('insert:test', () => (calls++, blocked))
  const [{ lsn: before }] = await sql`select pg_current_wal_lsn() as lsn`
  await sql`insert into test (name) values ('a')`
  await until(() => calls === 1)
  await delay(100)
  const [{ held }] = await sql`
    select confirmed_flush_lsn <= ${ before }::pg_lsn as held from pg_replication_slots where slot_name = 'postgresjs_confirm'
  `
  release()
  await delay(100)
  await sub.end()
  const [{ moved }] = await sql`
    select confirmed_flush_lsn > ${ before }::pg_lsn as moved from pg_replication_slots where slot_name = 'postgresjs_confirm'
  `
  return ['true true', held + ' ' + moved, await done('postgresjs_confirm')]
})

t('subscribe gets truncate and the transaction of each change', { timeout: 10 }, async() => {
  const { sql, done } = await replicating()
      , seen = []
      , sub = postgres({ database: 'postgres_js_test', publications: 'alltables' })

  await sub.subscribe('*:test', (row, info) => seen.push(info))
  await sql`insert into test (name) values ('a')`
  await sql`truncate test restart identity`
  await until(() => seen.length === 2)
  await sub.end()
  const [insert, truncate] = seen
  return [
    'insert truncate test true true true',
    [
      insert.command,
      truncate.command,
      truncate.relation.table,
      truncate.restartIdentity,
      /^[0-9A-F]+\/[0-9A-F]+$/.test(insert.lsn),
      insert.time instanceof Date && typeof insert.xid === 'number'
    ].join(' '),
    await done()
  ]
})

t('subscribe with a persistent slot reconnects after the server ends it, without loss or repeats', { timeout: 10 }, async() => {
  const { sql, done, replica } = await replicating('postgresjs_reconnect')
      , seen = []
      , sub = replica()
  let subscribed = 0

  await sub.subscribe('insert:test', row => seen.push(row.name), () => subscribed++, () => {})
  await sql`insert into test (name) values ('a')`
  await until(() => seen.length === 1)
  await delay(100)
  await sql`select pg_terminate_backend(active_pid) from pg_replication_slots where slot_name = 'postgresjs_reconnect'`
  await sql`insert into test (name) values ('b')`
  await until(() => seen.length >= 2, 6000)
  await delay(100)
  await sub.end()
  return ['a,b 2', seen.join() + ' ' + subscribed, await done('postgresjs_reconnect')]
})

t('subscribe does not pile up listeners across reconnects (#1087)', { timeout: 20 }, async() => {
  const until = async fn => { while (!fn()) await delay(20) }
  const sql = postgres({
    database: 'postgres_js_test',
    publications: 'alltables',
    fetch_types: false
  })
  await sql.unsafe('drop publication if exists alltables; create publication alltables for all tables')
  await sql`create table test (id serial primary key, name text)`

  const warnings = []
      , onwarning = x => warnings.push(x.name)
      , result = []
  const seen = { subscribes: 0 }
  process.on('warning', onwarning)

  const { unsubscribe, sql: subscribeSql } = await sql.subscribe(
    'insert:test',
    row => result.push(row.name),
    () => seen.subscribes++,
    () => {}
  )

  for (let i = 1; i <= 12; i++) {
    const before = seen.subscribes
    await subscribeSql.close()
    await until(() => seen.subscribes !== before)
  }

  await sql`insert into test (name) values ('after')`
  await until(() => result.length)
  await unsubscribe()
  process.off('warning', onwarning)

  return [
    '13 after',
    seen.subscribes + ' ' + result.join() + warnings.join(),
    await sql`drop table test`,
    await sql`drop publication alltables`,
    await sql.end()
  ]
})

t('subscribe parses custom array types and domains like queries do', { timeout: 10 }, async() => {
  const sql = postgres({
    database: 'postgres_js_test',
    publications: 'custom_types_pub'
  })

  await sql.unsafe(`
    create type subscribe_mood as enum ('a', 'b');
    create domain subscribe_positive as int check (value > 0);
    create table test (id serial primary key, moods subscribe_mood[], p subscribe_positive);
    create publication custom_types_pub for table test
  `)

  const result = []
  const { unsubscribe } = await sql.subscribe('insert:test', row => result.push(row))
  await sql`insert into test (moods, p) values ('{a,b}', 5)`
  const [queried] = await sql`select moods, p from test`
  await until(() => result.length)
  await unsubscribe()

  return [
    JSON.stringify({ moods: queried.moods, p: queried.p }),
    JSON.stringify(result[0] && { moods: result[0].moods, p: result[0].p }),
    await sql.unsafe('drop publication custom_types_pub; drop table test; drop type subscribe_mood; drop domain subscribe_positive'),
    await sql.end()
  ]
})

t('subscribe without publications rejects each time it is called', async() => {
  const sql = postgres({ database: 'postgres_js_test', publications: '' })
  const errors = await Promise.all([1, 2].map(() => sql.subscribe('*', () => {}).catch(e => e.message)))
  return ['Missing publication names,Missing publication names', errors.join(), await sql.end()]
})

t('subscribe calls every handler of an event, until each unsubscribes', { timeout: 10 }, async() => {
  const { sql, done } = await replicating()
      , sub = postgres({ database: 'postgres_js_test', publications: 'alltables' })
      , seen = []

  const a = await sub.subscribe('insert:test', row => seen.push('a' + row.id))
  await sub.subscribe('insert:test', row => seen.push('b' + row.id))
  await sql`insert into test (name) values ('x')`
  await until(() => seen.length === 2)
  a.unsubscribe()
  await sql`insert into test (name) values ('y')`
  await until(() => seen.length === 3)
  await delay(50)
  await sub.end()
  return ['a1,b1,b2', seen.join(), await done()]
})

async function failing(onerror) {
  const { sql, done } = await replicating()
      , { user } = sql.options
      , seen = []
      , errors = []
  let fail = false
    , subscribes = 0

  const sub = postgres({
    database: 'postgres_js_test',
    publications: 'alltables',
    user: () => {
      if (fail)
        throw new Error('no user now')

      return user
    }
  })

  const { sql: replication } = await sub.subscribe(
    'insert:test',
    row => seen.push(row.name),
    () => subscribes++,
    onerror && (error => errors.push(error.message))
  )
  fail = true
  await replication.close()
  await until(() => onerror ? errors.length : console.error.calls)
  fail = false
  await until(() => subscribes === 2)
  await sql`insert into test (name) values ('after')`
  await until(() => seen.length)
  await sub.end()
  await done()
  return seen.join() + ' ' + (errors[0] || console.error.calls)
}

t('subscribe reports a failed reconnect to onerror and retries', { timeout: 10 }, async() =>
  ['after no user now', await failing(true)]
)

t('subscribe logs a failed reconnect when no subscription has onerror', { timeout: 10 }, async() => {
  const error = console.error
  console.error = (...xs) => (console.error.calls = xs[1] && xs[1].message)
  try {
    return ['after no user now', await failing(false)]
  } finally {
    console.error = error
  }
})

t('subscribe confirms its position to the server on an interval', { timeout: 10 }, async() => {
  const { sql, done } = await replicating()
      , seen = []
      , sub = postgres({
        database: 'postgres_js_test',
        publications: 'alltables',
        timers: { ...sql.options.timers, setTimeout: (fn, ms) => setTimeout(fn, ms === 10000 ? 50 : ms) }
      })

  await sub.subscribe('insert:test', row => seen.push(row.name))
  await sql`insert into test (name) values ('a')`
  const [{ lsn }] = await sql`select pg_current_wal_lsn() as lsn`
  await until(() => seen.length)
  await delay(200)
  const [{ confirmed }] = await sql`
    select bool_or(confirmed_flush_lsn >= ${ lsn }::pg_lsn) as confirmed from pg_replication_slots where slot_name like 'postgresjs_%'
  `
  await sub.end()
  return ['a true', seen.join() + ' ' + confirmed, await done()]
})

t('subscribe gives unchanged TOAST values as undefined, transforms values and reports a throwing handler', { timeout: 30 }, async() => {
  const { sql, done } = await replicating()
      , seen = []
      , errors = []
      , sub = postgres({
        database: 'postgres_js_test',
        publications: 'alltables',
        transform: { value: { from: (x, column) => column.name === 'name' && x ? x.toUpperCase() : x } }
      })

  await sql`alter table test add column big text`
  await sub.subscribe('update:test', row => seen.push(row.name + ' ' + typeof row.big))
  await sub.subscribe('update:test', () => { throw new Error('sync') }, () => {}, e => errors.push(e.message))
  await sql`insert into test (name, big) values ('a', (select string_agg(md5(random()::text), '') from generate_series(1, 1000)))`
  await sql`update test set name = 'b'`
  await until(() => seen.length && errors.length, 20000, () => JSON.stringify({ seen, errors }))
  await sub.end()
  return ['B undefined sync', seen.join() + ' ' + errors.join(), await done()]
})

t('subscribe gives a column named __proto__ as an own property of the row', { timeout: 10 }, async() => {
  const { sql, done } = await replicating()
      , sub = postgres({ database: 'postgres_js_test', publications: 'alltables' })
      , seen = []

  await sql`alter table test add column "__proto__" json`
  await sub.subscribe('insert:test', row => seen.push(row))
  await sql`insert into test (name, "__proto__") values ('a', '{"isAdmin": true}')`
  await until(() => seen.length)
  await sub.end()
  const [row] = seen
      , own = Object.getOwnPropertyDescriptor(row, '__proto__')
  return ['undefined true true', [typeof row.isAdmin, Object.getPrototypeOf(row) === Object.prototype, own.value.isAdmin].join(' '), await done()]
})
