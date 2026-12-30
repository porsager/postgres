import { EventEmitter } from 'node:events'
import { t } from '../test.js'
import Subscribe from '../../src/subscribe.js'
import { Clock } from '../sim/net.js'

t('sql.end() clears a pending subscribe reconnect timer', async() => {
  const { clock, server, subscribe } = setup()
  await subscribe('*', () => {}, () => {}, () => {})
  server.query = offline
  server.onclose()
  await clock.run(10)
  const before = clock.pending
  await subscribe.sql.end()
  return ['1,0', before + ',' + clock.pending]
})

t('sql.end() settles a subscribe waiting for the reconnect', async() => {
  const { clock, server, subscribe } = setup()
  await subscribe('*', () => {}, () => {}, () => {})
  server.query = offline
  server.onclose()
  await clock.run(10)
  let settled = false
  subscribe('insert', () => {}).finally(() => settled = true)
  await new Promise(setImmediate)
  const before = settled
  await subscribe.sql.end()
  await new Promise(setImmediate)
  return ['false,true,0', before + ',' + settled + ',' + clock.pending]
})

t('A subscribe waiting for the reconnect settles when the connection closes during the attempt', async() => {
  const { clock, server, subscribe } = setup()
  let settled = false
    , waiting = null

  await subscribe('*', () => {}, () => {}, () => {
    waiting || (waiting = subscribe('insert', () => {}).finally(() => settled = true))
  })
  server.query = () => {
    server.query = online
    server.onclose()
    return offline()
  }
  server.onclose()
  await clock.run(1000)
  await subscribe.sql.end()
  return ['true,true,0', !!waiting + ',' + settled + ',' + clock.pending]
})

t('sql.end() during a reconnect ends the stream it opens', async() => {
  const { clock, server, subscribe } = setup()
  await subscribe('*', () => {}, () => {}, () => {})
  let open
    , ended = false
  server.query = () => {
    const query = online()
    query.writable = () => new Promise(r => open = r)
    return query
  }
  server.onclose()
  await clock.run(10)
  await subscribe.sql.end()
  const stream = Object.assign(new EventEmitter(), {
    destroyed: false,
    writable: false,
    end: () => (ended = true, stream.emit('close'))
  })
  open(stream)
  await new Promise(setImmediate)

  return [true, ended]
})

function setup() {
  const clock = Clock()
      , server = { query: online, onclose: null }

  const subscribe = Subscribe(options => {
    server.onclose = options.onclose
    return {
      unsafe: () => server.query(),
      end: async() => {},
      close: async() => {}
    }
  }, {
    publications: 'pub',
    timers: clock.timers
  })

  return { clock, server, subscribe }
}

function offline() {
  return Promise.reject(new Error('offline'))
}

function online() {
  const query = Promise.resolve()
  query.watch = () => {}
  query.writable = async() => Object.assign(new EventEmitter(), {
    destroyed: true,
    writable: false,
    end: () => {}
  })
  return query
}
