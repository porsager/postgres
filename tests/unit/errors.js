import { EventEmitter } from 'events'
import { t } from '../test.js'
import { PostgresError } from '../../src/errors.js'
import postgres from '../../src/index.js'

const here = new URL(import.meta.url).pathname
const offline = () => postgres({ host: 'localhost', port: 1, connect_timeout: 1, max: 1 })

t('PostgresError from server fields', async() => {
  const e = new PostgresError({ message: 'division by zero', code: '22012', severity: 'ERROR' })
  return [
    'true|PostgresError|division by zero|22012|ERROR',
    [e instanceof Error, e.name, e.message, e.code, e.severity].join('|')
  ]
})

t('PostgresError from a message string', async() => {
  const e = new PostgresError('Error message.')
  return ['Error message.|false', e.message + '|' + ('0' in e)]
})

t('PostgresError is exported from the package', async() => [
  true,
  postgres.PostgresError === PostgresError
])

t('Connection error stack is writable and configurable', async() => {
  const sql = offline()
  const e = await sql`select 1`.catch(x => x)
  await sql.end()
  const d = Object.getOwnPropertyDescriptor(e, 'stack')
  e.stack = 'y'
  return ['true,true,y', [d ? d.writable !== false || !!d.set : true, d ? d.configurable : true, e.stack].join()]
})

t('Connection error stack includes the calling line', async() => {
  const sql = offline()
  const e = await sql`select 1`.catch(x => x)
  await sql.end()
  return [true, e.stack.includes(here)]
})

t('Connection error without a stack rejects queued queries with the calling line', async() => {
  const error = Object.assign(new Error('getaddrinfo EAI_AGAIN db.invalid'), { code: 'EAI_AGAIN' })
  Object.defineProperty(error, 'stack', { value: undefined })
  const sql = postgres({ socket: () => { throw error }, max: 1 })
  const [a, b] = await Promise.all([sql`select 1`.catch(x => x), sql`select 2`.catch(x => x)])
  await sql.end()
  return [
    'EAI_AGAIN|EAI_AGAIN|Error: getaddrinfo EAI_AGAIN db.invalid|true',
    [a.code, b.code, a.stack.split('\n')[0], a.stack.includes(here)].join('|')
  ]
})

t('Reserve connection error stack includes the calling line', async() => {
  const sql = offline()
  const e = await sql.reserve().catch(x => x)
  await sql.end()
  return [true, e.stack.includes(here)]
})

t('Begin connection error stack includes the calling line', async() => {
  const sql = offline()
  const e = await sql.begin(tx => tx`select 1`).catch(x => x)
  await sql.end()
  return [true, e.stack.includes(here)]
})

t('Undefined value error stack includes the calling line', async() => {
  const sql = offline()
  const e = await sql`select ${ undefined }`.catch(x => x)
  await sql.end()
  return ['UNDEFINED_VALUE|true', e.code + '|' + e.stack.includes(here)]
})

t('Not tagged error has a code', async() => {
  const sql = offline()
  const e = await Promise.resolve().then(() => sql('select 1')).catch(x => x)
  await sql.end()
  return ['NOT_TAGGED_CALL', e.code]
})

// Like the Workers socket, destroy() emits close before it returns
function closing(reply) {
  const x = new EventEmitter()
  x.write = () => (setImmediate(() => x.emit('data', reply)), true)
  x.destroy = () => x.emit('close')
  x.end = x.pause = x.resume = x.setKeepAlive = () => {}
  return x
}

async function startupError(reply, options) {
  const sql = postgres({ socket: () => closing(reply), ssl: false, max: 1, connect_timeout: 1, ...options })
  const e = await sql`select 1`.catch(x => x)
  await sql.end({ timeout: 0 })
  return e.code
}

t('Authentication error survives a socket that closes on destroy (#1349)', async() => [
  'CHANNEL_BINDING_REQUIRED',
  await startupError(Buffer.from([82, 0, 0, 0, 8, 0, 0, 0, 3]), { channel_binding: 'require' })
])

t('Protocol error survives a socket that closes on destroy (#1349)', async() => [
  'PROTOCOL_ERROR',
  await startupError(Buffer.from([82, 0, 0, 0, 1]))
])
