import { EventEmitter } from 'node:events'
import { t } from '../test.js'
import Subscribe from '../../src/subscribe.js'
import { Clock } from '../sim/net.js'

t('sql.end() clears a pending subscribe reconnect timer', async() => {
  const clock = Clock()
  let onclose
    , fail = false

  const fakePostgres = opts => {
    onclose = opts.onclose
    return {
      unsafe: () => {
        if (fail)
          return Promise.reject(new Error('offline'))

        const p = Promise.resolve()
        p.watch = () => {}
        p.writable = async() => Object.assign(new EventEmitter(), {
          destroyed: true,
          writable: false,
          end: () => {}
        })
        return p
      },
      end: async() => {},
      close: async() => {}
    }
  }

  const subscribe = Subscribe(fakePostgres, {
    publications: 'pub',
    timers: clock.timers
  })

  await subscribe('*', () => {}, () => {}, () => {})
  fail = true
  onclose()
  await clock.run(10)
  const before = clock.pending
  await subscribe.sql.end()
  return ['1,0', before + ',' + clock.pending]
})
