import Stream from 'stream'

export default function largeObject(sql, oid, mode = 0x00020000 | 0x00040000) {
  return new Promise((resolve, reject) => {
    const transaction = sql.begin(async sql => {
      let finish
        , fail
      !oid && ([{ oid }] = await sql`select lo_creat(-1) as oid`.transform(false))
      const [{ fd }] = await sql`select lo_open(${ oid }, ${ mode }) as fd`.transform(false)

      const lo = {
        writable,
        readable,
        close     : () => sql`select lo_close(${ fd })`.then(() => (finish(), transaction), error => (fail(error), Promise.reject(error))),
        tell      : () => sql`select lo_tell64(${ fd })`,
        read      : (x) => sql`select loread(${ fd }, ${ x }) as data`,
        write     : (x) => sql`select lowrite(${ fd }, ${ x })`,
        truncate  : (x) => sql`select lo_truncate64(${ fd }, ${ x })`,
        seek      : (x, whence = 0) => sql`select lo_lseek64(${ fd }, ${ x }, ${ whence })`,
        size      : () => sql`
          select
            lo_lseek64(${ fd }, location, 0) as position,
            seek.size
          from (
            select
              lo_lseek64($1, 0, 2) as size,
              tell.location
            from (select lo_tell64($1) as location) tell
          ) seek
        `
      }

      resolve(lo)

      return new Promise((resolve, reject) => (finish = resolve, fail = reject))

      async function readable({
        highWaterMark = 2048 * 8,
        start = null,
        end = Infinity
      } = {}) {
        let max = end - start
        start != null && await lo.seek(start)

        return new Stream.Readable({
          highWaterMark,
          read(size) {
            const l = Math.min(size, max)
            max -= l
            lo.read(l).transform(false).then(([{ data }]) => {
              data.length && this.push(data)
              if (data.length < l || max === 0)
                this.push(null)
            }, error => this.destroy(error))
          }
        })
      }

      async function writable({
        highWaterMark = 2048 * 8,
        start = null
      } = {}) {
        start != null && await lo.seek(start)

        return new Stream.Writable({
          highWaterMark,
          write(chunk, encoding, callback) {
            lo.write(chunk).then(() => callback(), callback)
          }
        })
      }
    })
    transaction.catch(reject)
  })
}
