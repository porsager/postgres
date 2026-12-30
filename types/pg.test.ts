import pg, { Pool, Client, DatabaseError, types, type PoolClient, type QueryResult } from './pg.js'

const pool = new Pool({ connectionString: 'postgres://localhost', max: 5, pipeline: true, prepare: true, onConnect: client => client.query('set work_mem = 1') })
new pg.Pool()
new Client('postgres://localhost')

async function queries() {
  const { rows, rowCount, fields } = await pool.query<{ id: number }>('select $1::int as id', [1])
  rows[0].id satisfies number
  rowCount satisfies number | null
  fields[0].dataTypeID satisfies number
  const array = await pool.query<[number, string]>({ text: 'select 1, $1', values: ['x'], rowMode: 'array' })
  array.rows[0][1] satisfies string
  const any: QueryResult = await pool.query({ name: 'n', text: 'select 1' })
  any.rows[0].whatever
}

async function clients() {
  const client: PoolClient = await pool.connect()
  client.on('notification', ({ channel, payload }) => channel + payload)
  await client.query('listen x')
  client.release()
  client.release(true)
  client.release(new Error('broken'))

  const single = await new Client({ stream: () => new (class {} as any)() }).connect()
  single.on('error', error => error.message)
  await single.end()
}

pool.on('error', (error, client) => client.processID satisfies number | null)
pool.on('connect', client => client.query('set x = 1'))
types.setTypeParser(types.builtins.INT8, BigInt)
types.setTypeParser(20, 'text', x => parseInt(x))
pg.defaults.parseInt8 = true
pool.query('select 1').catch(e => e instanceof DatabaseError && e.code satisfies string | boolean)

// @ts-expect-error callbacks are not supported
pool.query('select 1', (error, result) => result)
// @ts-expect-error callbacks are not supported
pool.connect((error, client) => client)

queries
clients
