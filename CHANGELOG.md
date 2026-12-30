# Changelog

## Unreleased

### Fixed

- **With `json: true` the keys of `json[]` and `jsonb[]` values are renamed in results too** (#1375). They were sent with renamed keys but came back as they are stored. Without `json: true` nothing changes.
- **Queries and transactions made while connecting keeps failing wait for the next attempt** (#1409). After two failed attempts they rejected at once with the previous attempt's error until the next attempt was due, also when the server was back. They now wait for the next attempt and get its result. The backoff between attempts is unchanged, and `queue_timeout` bounds the wait.
- **An `ArrayBuffer` or a `DataView` in `sql([...])` is a single parameter** (#1444). They were taken for a row without columns, so an `in` list with one of them became `(null)` and matched nothing, and a longer list or a values list was a syntax error.
- **`close()` on a large object resolves once its transaction is committed** (#1443). It resolved when `lo_close` returned, so another connection could still read the old content right after, and a commit that failed, as when the connection was lost, went unreported. `close()` now rejects with that error.
- **Queries made while a `copy ... to stdout` is read no longer wait behind it** (#1442). Once the copy started, the pool sent other queries to its connection, where they waited until the copy was read, so a loop that awaited queries between chunks never got past the first. A connection now gets no other queries until its copy has been read; queries that wait for it are in the pool's queue, where `queue_timeout` applies.
- **A prepared statement canceled, or stopped by `statement_timeout` or `lock_timeout`, while it waits for a lock rejects** (#1441). Postgres takes the locks when it binds the statement, so the error came before the statement ran and was taken for a stale one. The query was run again, waited for the same lock, and the cancel was lost.
- **`sql.prepare()` keeps the transaction name as given** (#1440). Characters such as `:` and `/` were removed, and a name with none left committed the transaction instead of preparing it. A transaction the server rolls back instead of preparing now rejects with `TRANSACTION_ROLLED_BACK`, as it does for `COMMIT`.
- **An `ArrayBuffer`, a `DataView` or any typed array is written to `bytea` as its bytes** (#1439). An `ArrayBuffer` was stored as the text `[object ArrayBuffer]`, also with the default `infer: true`.
- **The insert helper works after a quoted schema-qualified table with an alias** (#1437), such as `insert into "s"."t" as x`. It threw `TypeError: x.replace is not a function`.
- **`sql.listen` makes one attempt at a time when its connection is lost again during a re-`LISTEN`** (#1434). Each loss started another attempt without a delay, so the attempts multiplied, and `onlisten` ran once for each of them after the server was back.

## v4.4.0 - 26 December 2026

### New

- **`cancel()` on a transaction's `sql` or a reserved connection cancels every query on it that hasn't finished** (#1408). It works as if `.cancel()` were called on each, and queries sent after the call are not affected.
- **`target_session_attrs` takes `any`, as libpq does** (#1419). It connects to any server, and given as an option or in a url it overrides `PGTARGETSESSIONATTRS`. Before, it threw as unsupported.

### Fixed

- **A traced query settles when it is empty or fails to build** (#1433). With a subscriber on the `postgres:query` tracing channel, an empty query, and with `debug: true` a query in a transaction that failed to build, threw an uncaught error instead of settling.
- **A prepared statement evicted at the 1000 statement limit is closed even when the next statement fails to parse** (#1432). The server kept it, so using it again in a transaction failed with `42P05 prepared statement already exists`. The `Close` is now written after the next `Sync`, so an error can't skip it.
- **`sql.file()` runs a file that starts with a byte order mark** (#1431), as `psql` does. The mark was sent as part of the query.
- **A RowDescription with an unterminated column name rejects with `PROTOCOL_ERROR`** (#1416). The decoder read on past the message, and could block the event loop for good.
- **A cursor canceled again before its first cancel lands no longer stalls its transaction** (#1418). Every later query in the transaction waited forever.
- **`target_session_attrs` `read-write` skips a hot standby, and `read-only` accepts one** (#1413). From Postgres 14, a server now counts as read-only when `default_transaction_read_only` or `in_hot_standby` is on, as in libpq.
- **A `port` option or query parameter sets the port of a Unix socket path** (#1421). The path kept the port from the url, so the option was ignored.
- **Temporal values in `sql([...])` are single parameters** (#1420). An `in` list or values list of Temporal values was built as rows.
- **`sql.end()` on a subscription waiting to reconnect clears the wait** (#1412). The timer kept the process alive for up to 10 seconds, and a `subscribe()` made during the wait now settles.
- **The types accept a `net.Socket` as `socket`** (#1411).
- **A subscribe pattern matches a one-letter table name, and one that starts with a command** (#1425). `insert:t` and `deleted_users` subscribed to nothing. A command now needs a `:` or the end of the pattern after it, so `insertusers` is the table `insertusers`.
- **Prepared statements recover from result type changes that preserve type OIDs** (#1415). Widening a `varchar` or changing a column's collation could cause every subsequent execution on the same connection to fail with `cached plan must not change result type`.
- **A cursor returned while a batch is in flight frees its connection** (#1403). `return()` during a pending `next()` left the connection waiting for good. The cursor now closes after that batch.
- **A cursor canceled before it is sent no longer stalls its reserved connection or transaction** (#1404). Inside `sql.reserve()` or `sql.begin()`, every later query on it waited forever.
- **A cursor canceled while it fetches stops** (#1405). If the fetch finished before the cancel reached the server, the cursor fetched on, and inside `sql.begin` the cancel was lost. It now rejects with `57014`.
- **A cancel request through a proxy that closes both directions on a half-close can't cancel the next query** (#1406). The request was sent with a half-close, so such a proxy closed the cancel connection at once, and the next query went out before the cancel had landed. Like libpq, the request is now written and the server closes the connection.
- **A canceled cursor whose consumer is slower than `cancel_timeout` keeps its connection** (#1407). A cancel that arrived while your code handled a batch waited for an answer from a server with nothing to cancel, and closed the connection after `cancel_timeout`. The cursor now just stops before its next fetch.
- **With `infer: true`, a number is no longer written as a timestamp after a `Date`** (#1400). A parameter type declared by one call was remembered as if the server had chosen it, so a number bound to the same statement afterwards, as in `select ${ 123 }::text` after `select ${ new Date() }::text`, was sent as a timestamp. With `prepare: false`, untyped values are now also written the same way on every run, as with prepared statements and in 3.x.
- **A `connection` option overrides the same setting in the query of a url** (#1393). `postgres('…?application_name=url', { connection: { application_name: 'option' } })` used the url's value, though options override the url everywhere else.
- **The traces of `sql.batch()` and `.describe()` have the connection they ran on** (#1394). Their `connection`, `host`, `port` and timings were missing from `postgres:query` traces.
- **Ending the pool closes a connection opened only to look up types** (#1397). With no idle connection, a lazy type lookup opened its own connection outside the pool, so `sql.end({ timeout: 0 })` resolved while that connection stayed open.
- **A pool that was refused connections opens more once the server accepts them again** (#1395). After a failed connection attempt, such as `53300` for too many connections, queries were pipelined onto the connections still open and no further attempt was made while any of them stayed open, so the pool kept that size until every connection had closed. Once the backoff has passed, a query waits for a new connection again, so the pool retries and grows back towards `max`.
- **SCRAM authentication derives its key without blocking the event loop, and accepts only an iteration count Postgres can send.**
- **SCRAM authentication refuses SASL messages that arrive out of order, as libpq does.**
- **A JSON key that a transform renames to `__proto__` stays an own key, as `JSON.parse` keeps it.**
- **An array value or error message that ends early is decoded without hanging.**

### Performance

- **Quoted array elements are read in slices** (#1426). Reading a `text[]` of quoted values takes about 30% less time end to end. JSON key transforms, `toCamel`, `toPascal` and the protocol writer do less work too.

## v4.3.0 - 8 December 2026

### New

- **`sql.listen` takes an `onerror` function** (#1367). It gets the error when the listening connection is lost and each time listening again fails, so an application can tell that notifications are being missed until `onlisten` runs again. Before, nothing reported it. The `onclose` option also gets the error as its second argument.

### Fixed

- **`user`, `password` and `dbname` in the query of a url are read as libpq reads them** (#1389). They were sent to the server as settings, so `?password=` was never used to authenticate, `?dbname=` didn't choose the database, and `?user=` reached the server but not the rest of the client, which then defaulted the database to your OS user name. The query overrides the rest of the url, and options override both.
- **A query queued behind a described one resolves on Cloudflare Hyperdrive when the Worker loads the Node entry** (#1388). 4.1.1 made the next query wait for a described one only with the sockets of the `workerd` entry, so a bundle that resolves `postgres` to its Node entry, which connects with `node:net` under `nodejs_compat`, still pipelined it and hung as in #1319 once a request ran more queries than `max`. Every socket on Cloudflare Workers now waits.
- **A helper is found after an escape string or a dollar-quoted string** (#1380). Reading back from a helper, a quote inside `E'it\'s'` or `$$it's$$` was taken for the end of a string, so the helper after it was built for the wrong place or threw. A `--` inside a dollar-quoted string is no longer taken for a comment either.
- **A `Temporal.ZonedDateTime` keeps an offset in seconds** (#1381). Its offset was rounded to whole minutes, which moved times in historical zones such as `Europe/Paris` before 1911 by up to 30 seconds.
- **`bytea` values are read with `bytea_output = 'escape'` too** (#1382). Only the hex format was read, so values in the escape format came back wrong.
- **A missing element in a sparse array is serialized like `undefined`** (#1383). It now uses the `undefined` transform, or throws `UNDEFINED_VALUE`, instead of sending an empty element.
- **`sql.batch` rejects a query listed twice, a `sql.file` query and a nested batch** (#1386). A query listed twice made the batch never settle, and the other two were sent as the text `undefined`. They now throw `BATCH_EXECUTED` and `BATCH_UNSUPPORTED` from `sql.batch` itself.
- **A copy chunk that can't be serialized errors the stream** instead of leaving part of itself in the connection's buffer to be sent with what follows. Only a single chunk of 2 GB or more could cause this.
- **`query_timeout` settles a query whose describe the server never answers** (#1384). A query with string or number parameters is described the first time a connection runs it, and canceling it then did not start the `cancel_timeout` clock, so if the server went silent the promise never settled. It now rejects with `QUERY_TIMEOUT` and cause `CANCEL_UNANSWERED`, like any other canceled query.
- **A helper in a `set` or select list is found after `is distinct from`, `similar to`, `within group` and `with time zone`** (#1374). Their `from`, `to`, `group` and `with` ended the search like the clauses they share a word with, so building the query threw.
- **An insert helper works in a `merge`** (#1373). `when not matched then insert ${ sql({ a: 1 }) }` builds the column list and values.
- **An insert helper works with a comment between `insert` and `into`** (#1376).
- **A column named like an `Object` property, such as `constructor`, no longer breaks a helper after it.** `select a as constructor, ${ sql({ b: 1 }) }` threw, as the word was looked up on a plain object.
- **A connection waits for a cancel request's connection to close before sending its next query** (#1379). Previously, if a canceled query finished while its cancel request was still in flight, postgres.js moved on to the next query and the late cancel could abort that unrelated query with `57014`. Connections now hold further writes until the server closes the cancel connection (routing other work to other pooled connections meanwhile), and close the connection instead of reusing it if a sent cancel isn't closed within `cancel_timeout`.
- **An insert helper after a table name with non-ASCII letters builds the insert** (#1369). Reading back from a helper treated only ASCII letters as part of a name, so `insert into müşteri ${ sql({ a: 1 }) }` didn't find the table and building the query threw. Like PostgreSQL, any non-ASCII character now counts as part of a name.
- **A copy read that fails with its first rows rejects its pipeline instead of crashing the process** (#1370). When the error arrived together with the copy's start, the readable was destroyed before your code had it, so its `error` had no listener. It now errors a turn later, once it has been handed over.
- **Closing a large object after an error frees its connection, and a failed read errors its readable** (#1371). A failed `close()`, as in a transaction aborted by an earlier error, left the transaction open and held its connection for good; it now rolls back. A failing read in `readable()` was an unhandled rejection and now destroys the stream with the error.
- **A listener that joins a channel while it is listened to again gets `onlisten` once** (#1368). Listening again after a reconnect ran `onlisten` for every listener on the channel, including one added meanwhile, which then got it a second time from its own `sql.listen`. Only listeners that were there when it started get it now.
- **`sql.listen` works with custom types given by name** (#1366). The listening connection doesn't fetch types, so with a type given by name, like `vector` or `citext`, every `sql.listen` threw `TYPE_NOT_FOUND`. It now leaves custom types out, as it neither sends parameters nor reads rows.
- **A prepared query whose execution raises `26000` runs once** (#1377). An `invalid_sql_statement_name` error raised while the query ran, such as from a function it calls, was taken for a missing prepared statement, so the query was prepared and executed again before rejecting, repeating side effects like `nextval`. Only a `26000` before the query is bound is retried now, as in 3.x.
- **A helper in a `set` or select list is found after `case`, `and`, `is`, `in` and `left()`** (#1365). Reading back from a helper, these words ended the search, so in ``update x set c = case when d then 1 else 2 end, ${ sql({ a: 1 }) }`` or ``select a is not null, ${ sql({ b: 1 }) }`` the helper wasn't recognised as part of the list, and building the query threw. They are now read past as part of an expression, `left(`, `right(`, `filter (` and `over (` count as calls, and `in` only makes an `in` list when nothing comes between it and the helper. A helper right after an operator, as in `then ${ ... }` or `between 1 and ${ ... }`, or inside a `case` that isn't closed yet, is still not a list item.
- **A `max_pipeline` below 1 is read as 1** (#1362). With `0`, queries waiting for a connection never ran.
- **`sql()` only treats an actual template strings array as a tagged template**. Some other values passed to sql() could be mistaken for one. Upgrading is recommended.

## v4.2.0 - 30 November 2026

### New

- **An error's stack is the native async stack of the code awaiting it.** A query error used to get a stack captured when the query was made, trimmed by matching Postgres.js's own file paths and spliced in, and with `debug` every query captured one up front. Now nothing is captured for queries that succeed, and a failing one gets the stack the runtime builds when your `await` resumes, through each async function above it: query errors, errors inside `sql.begin` and `sql.reserve`, cursors, `forEach`, `.describe()`, and a failed connection for `sql.begin` or `sql.reserve`. Synchronous functions that only pass a query on without awaiting it aren't part of an async stack, and Bun's runtime doesn't yet follow the chain through a query, so there the stack has none of your frames.
- **A `sql.begin` or `sql.reserve` waiting for a connection can be cancelled** (#1322). Their promise has `.cancel()` and `.signal()`, as a query does. While it waits, either takes it out of the queue and rejects it with `57014`, so the transaction callback never runs and no connection is handed over. Before, a caller with a deadline could not give up its place, and the callback ran once a connection freed up. Once it has its connection, both do nothing.
- **``sql`…`.transform(false)`` gives a query's results without the instance's `transform`** (#1333). Its columns keep the server's names, and its values and rows are what the server and its parsers give, so a query with `.parsers()` gets exactly what its parsers return. Code given an app's `sql`, a transaction or a reserved connection can't see the app's `transform`, and with `postgres.camel` the keys of its JSON values were renamed. With a column transform, each of `result.columns` also has `_name`, the name the server gave the column.
- **The function form of `.parsers()` gets the column's position** (#1333). `.parsers((column, i) => …)` can pick a parser for each of several columns with the same name.
- **`decode` on a custom type** (#1335). A custom type can read its values from the bytes of their text with `decode(x, start, end)`, so no string is made for `parse`. It returns what `parse` would, and reads the type's columns in query results, `.parsers()` included. Arrays of the type still go through `parse`, and a type without `decode` is read as before. Reading `timestamptz` as an ISO string with microseconds and `int8` as a `BigInt` this way, 25,000 rows of 12 columns took about half the CPU and less than half the memory allocated.
- **`require_auth` limits the authentication methods the server may ask for**, as libpq's (#1348). A comma separated list of `password`, `md5`, `gss`, `sspi`, `scram-sha-256` and `none`, or the same with `!` to allow all but those, also in the url or as `PGREQUIREAUTH`. Any other request ends the connection with `AUTH_METHOD_REFUSED` before anything is sent, so a server that isn't the one you meant to reach can't ask for the password in the clear.
- **Temporal values are written as their date and time types** (#1350). An `Instant` or `ZonedDateTime` is written for `timestamptz`, a `PlainDateTime` for `timestamp`, a `PlainDate` for `date`, a `PlainTime` for `time` and a `Duration` for `interval`, and `infer: true` types them so. They are sent without the time zone and calendar annotations, years before 1 as BC and a negative duration with each field negative, since PostgreSQL reads neither `[Europe/Copenhagen]` nor `-P1D`. Before, any Temporal value threw a `TypeError`, whatever the parameter's type. Results are still `Date`s, and custom types with `parse` read them as Temporal.

### Fixed

- **A query cancelled while the server describes its parameters is not run** (#1347). A query whose parameter types the server names first is written in two parts, and a `.cancel()` or `.signal()` between them only sent a cancel request, which found nothing running, so the second part ran the query anyway. It is now not written, and the query rejects with `57014`; in a transaction the transaction fails, as with any canceled query.
- **`unlisten()` resolves while the server can't be reached or refuses connections** (#1359). It sent `UNLISTEN` even when the listening connection was gone, so it waited for a new connection, as long as the reconnect backoff, and then rejected with that connection's error: `ECONNREFUSED`, `CONNECT_TIMEOUT`, or one the server sent, such as `57P03` while it starts up. A lost connection already ended its `LISTEN`, so `unlisten()` now only drops the channel then, and a `LISTEN` that was being sent again on reconnect is followed by an `UNLISTEN` once it's back. The channel's retry timer is cleared too, so it no longer kept the process alive for up to 20 seconds after the last `unlisten()`.
- **A connection lost during the type load retries it** (#1351, #1352). A terminated backend (`57P01`) or a connection exception (class `08`) counted as the server's answer, so the pool marked types loaded with none read, and arrays of custom types came back as text for the rest of its life.
- **A failed sign-in keeps its own error** (#1349, #1353). On Cloudflare Workers closing the socket settled the attempt first, so `CHANNEL_BINDING_REQUIRED` or a protocol error came back as `CONNECTION_CLOSED`.
- **`sql.array()` is a type error** (#1354, #1355). It was declared as returning `never`, which TypeScript accepts as any value, so code from 3.x compiled and then threw `ARRAY_REMOVED`.
- **A `Date` before year 1 or after year 9999 is written in a form PostgreSQL accepts** (#1356). `toISOString()` writes those years with a sign and six digits, so a date read from the database couldn't be written back.
- **A message longer than its type can be ends the connection with `PROTOCOL_ERROR`**, as in libpq (#1346). Only row descriptions, rows, parameter descriptions, copy data, errors, notices, notifications and function results may be longer than 30,000 bytes; any other was taken at its word up to 1 GB, so a stream out of step allocated a buffer that size and waited for it.
- **`onread` is used on Deno 2.8 and later** (#1346). Earlier versions don't implement it, so a plain connection threw `Not implemented: LibuvStreamWrap.prototype.useUserBuffer`.
- **The insert helper given an empty array throws `NO_COLUMNS`** (#1341). `sql([])` built `insert into x ()`. Columns given beside it, `sql([], 'a')`, still build `("a")`.
- **A second `.signal()` replaces the first, and a cursor's async iterator clears its timer and abort listener** (#1342). The first signal stayed attached and could still cancel the query, and an iterator that finished left its `query_timeout` timer and listener behind.
- **A query trace's `sent` is when its bytes are written** (#1347). It was set when the query was accepted, before the write that waits for the current turn to end.
- **A TLS connection on Deno reads results larger than one socket read again** (#1346). 4.0 paused the socket when startup handed it to the connection and resumed it after. Deno's `node:tls`, at least in Deno 2.1 which Supabase Edge Functions run, corrupts what it reads after a pause and resume, so a result spanning more than one read failed with `PROTOCOL_ERROR` or hung, and a misread message length under 1 GB was allocated as a buffer of that size. Startup now holds what arrives during the handover instead of pausing, as v3 never paused there.
- **A `Date`, `Buffer` or `sql.typed()` value in `sql([...])` is one value, not a row** (#1326). An `in` list took any object as a row, so `sql([date])` became `in (null)`, two dates a syntax error, and a `Buffer` or typed value was split into its fields, so the list matched the wrong rows without an error.
- **`sql.subscribe()` takes the command in any case** (#1327). `'INSERT:users'` was accepted but kept as written, while events arrive as `insert`, so its callback never ran.
- **A comma separated `port` in a url or `PGPORT` gives one port per host**, as libpq does (#1328). Each host got `NaN`. A list whose length doesn't match the hosts throws.
- **`max` from a url or `PGMAX` is a number** (#1337). It stayed a string, so `?max=1` didn't turn the scheduler off as `max: 1` does.
- **A helper after an SQL comment builds the right clause** (#1329). A `--` or `/* */` comment before `${ sql(...) }` was read as SQL when the helper looked back for its clause, so a comment with a word like `from` or `where` in it, or an apostrophe, made `insert into x -- rows from the import ${ sql(row) }` or `update x set -- the user's name ${ sql(row) }` fail with `TypeError: x.replace is not a function`. Comments are now skipped, nested block comments included, while `--` and `/*` inside quoted strings, quoted identifiers and dollar quotes are left alone.
- **`false` or `disable` in a `PG…` environment variable turns that option off** (#1340), as it already did in a url. `PGPREPARE=false`, `PGFETCH_TYPES=false` and `PGSCHEDULER=false` were kept as the string, which counts as on, so the option stayed enabled.
- **The npm package includes the licence text** (#1339, #1344). `UNLICENSE` is now in the package's `files`, since npm only adds a file named `LICENSE` or `LICENCE` on its own.
- **A cursor used as an async iterator rejects when its connection closes between batches** (#1330, #1166). Each `next()` gave the query a `reject` tied to its own promise, which had already resolved with the last batch while the loop body ran. An error from the connection closing then was lost, and the next `next()` ended the loop as if all rows had been read, so `for await … of query.cursor(n)` returned a partial result without an error. The error is now kept and thrown from the next `next()`, as `cursor(n, fn)` rejects with it.
- **Canceling a `sql.batch` queued behind another query honors `cancel_timeout`.** `cancelBatch` did not start the silence timer that `cancel()` starts for a queued query, so the batch and its `cancel()` stayed pending when the earlier query never finished.
- **A number for a `timestamptz`, `timestamp` or `date` parameter is written as epoch milliseconds again** (#1324). 4.0 sent a number as its digits before the server had named the parameter's type, so `${ Date.now() }` for a timestamp failed with `22008`, where v3 wrote it as that instant. The first time a statement with a number parameter runs, the pool now waits for the server's parameter types, at the cost of one round trip, and remembers them for that statement.
- **A value typed with `sql.typed()` is written as its own type when the server types the other parameters** (#1334). A statement with an untyped parameter learns its parameter types from the server, and once it had them it wrote every value with the serializer of the server's type, a typed value included. JSON text typed as `unknown` (705) for a `jsonb` parameter went through `JSON.stringify` again and was stored as a JSON string, from the statement's second run on, or from its first when the untyped value was not `null`.

### Performance

- **A helper finds its clause with less work.** Looking back from `${ sql(...) }` for the clause it belongs to tested each character with a regular expression. It now compares character ranges, so building a query with helpers takes over a quarter less time on one line, and 60% less for a helper 30 lines after its `select`.
- **`debug: true` no longer costs an `Error` for every query.** The stack it captured up front is replaced by the native one, so a successful query with `debug` on takes less than half the time it did.
- **Less work for each query in the client.** The protocol writer and the pool's queue had a getter that put them in V8's slow dictionary mode, so every call on them was a hash lookup. They now keep plain fields with shared methods. A tagged query finds its prepared statement by comparing parameter types, without joining them into a string. A query declares all its fields when it is created, the command tag is read without making strings, and one timestamp serves all results in a chunk. With these and the two entries below, a client against an in-process server uses 2.7 µs of CPU per query where 4.1.1 used 5.0 µs.
- **Placing a query reads plain fields in one pass.** The pool read each connection's state through getters on every query, in up to four passes over all connections, so the cost of placing a query grew with the pool. A connection now keeps the state the pool reads as plain fields declared once, and the pool reads them from an array in one pass, with a second only when the scheduler is needed. Placement is unchanged. With 20 queries in flight per connection, the client uses about a quarter less CPU per query at `max: 10` and about a third of it at `max: 90`.
- **The scheduler weighs a connection's queue without walking it.** With a query of more than 5 ms in flight, the pool picks a connection for each query by its queued work, and summed the estimated cost of every query queued on every connection to do it. Each connection now keeps that sum, and a count of its slow queries, as queries are queued and finish. With 200 fast queries in flight beside 20 slow ones, the client uses about a tenth less CPU per query.

## v4.1.1 - 11 November 2026

### Fixed

- **A statement `sql.begin` sends after its own `COMMIT` or `ROLLBACK` is rejected** (#1320). A statement the callback did not await, sent between the transaction's `COMMIT` or `ROLLBACK` and the release of its connection, ran outside the transaction, and after a rollback its write was kept. It now rejects with `UNSAFE_TRANSACTION`, as a statement after the transaction has ended does.
- **A command after a select in a multi-statement simple query has no columns** (#1321). In `sql.unsafe('select …; rollback')` the `ROLLBACK` result had the columns of the `SELECT` before it.
- **A query queued behind one with an untyped string or boolean parameter resolves on Cloudflare Hyperdrive** (#1319). Such a query is described first, and 4.1.0 sent its Bind, Execute and Sync together with the next query, which never resolved through Hyperdrive. On Cloudflare Workers the next query now waits until the described one is done, as in 3.4.9. Other runtimes still pipeline it.
- **`.cursor()` yields the rows of `SHOW`, `EXPLAIN` and other commands without a row count.** Their last batch was only passed on when the command tag had a count, so a cursor over them yielded nothing.
- **`PGSSLMODE` is kept when a url has `sslrootcert`, `sslcert` or `sslkey`.** Such a url without an `sslmode` used `require` even if `PGSSLMODE` was set, so `PGSSLMODE=verify-full` dropped the host name check and `PGSSLMODE=disable` used TLS.
- **A connection error without a `stack` rejects the waiting queries** (#1312). Adding the calling line to such an error threw, so the queries waiting for a connection never settled and the pool stopped retrying. On Bun a DNS error such as `EAI_AGAIN` has no `stack`, so a query to a host that doesn't resolve hung forever.
- **A canceled `sql.batch` no longer keeps the process alive for `cancel_timeout`** (#1317, #1318). The timer that waits for the cancel to be answered was left running after the batch rejected, so the process stayed up for 5 seconds after `sql.end()`.
- **A JSON key ending with `_` no longer makes `toCamel` and `toPascal` throw** (#1313). With `transform: postgres.camel`, such a key made the whole query throw. The trailing `_` is now kept, so `a_` stays `a_`, and an empty key stays empty instead of becoming `undefined`.

## v4.1.0 - 5 November 2026

### New

- **`query_timeout`** (#1278). Seconds a query may take, waiting for a connection and running together, before it is canceled and rejects with `QUERY_TIMEOUT`. Off by default. Unlike `statement_timeout` it also ends a query whose server or network has gone silent, which TCP alone takes many minutes to notice. Transaction control queries and `forEach` are limited too; cursors, streams and `sql.listen` are not.
- **`cancel_timeout`**, 5 seconds by default: how long a canceled query may take to end before its connection is closed.
- **`sql.batch([queries])`** sends queries in one round trip with a single Sync: outside a transaction they commit or roll back together, and the batch rejects with the failing query's position in `error.index`.
- **`json` on a transform** (#1169). The built-in transforms rename the keys of JSON values in results but send JSON values as they are. `json: false` leaves JSON values as they are both ways, and `json: true` renames their keys when sending too, with the transform's `column.to`. Without it nothing changes.
- **`eager_types`**: `true` reads array types and domains when the pool starts instead of when a query first meets one.
- **`sql.identifier(...parts)`** (#1292). An identifier from its parts, each quoted as it is and joined with `.`, for a name that contains a dot, which `sql(name)` reads as a separator: `sql.identifier('acme.inc', 'users')` gives `"acme.inc"."users"`. The `transform` is not applied. With no parts it throws `NO_PARTS`.
- **Node.js 18** is supported again: `engines` is `>=18` and CI runs it. Nothing in Postgres.js needs 20; `using`, `await using` and tracing are used where the runtime has them. Loading it with `require` still needs Node.js 20.19 or 22.12.
- **``sql`...`.parsers(parsers)``** (#1294). A query's own parsers, for its rows only: by type, `{ [oid]: parse }`, on top of the instance's `types`, or a function that gets each column and returns the parser for it, `null` for the server's text. A library that knows how to decode some queries' columns can decode them once, inside the row reader, while every other query on the instance and its pool keeps the instance's parsers. Such a query receives every column as text, so `bytea` and the integer arrays otherwise read in binary reach its parsers as text. A query without `.parsers()` reads its rows as before.

### Fixed

- **`sql.listen` keeps its connection after the last `unlisten()`** (#1298). The connection was closed so the process could exit (#1022), which made every following `listen()` connect again: about 3.5 ms instead of 0.1 ms per `listen`. It now stays open without keeping the process alive once nothing is listened.
- **`PGSSLMODE` is read** (#1307). It was ignored, so `PGSSLMODE=verify-full` connected in plain text without an error. This may change how existing setups connect: `require` now uses TLS and fails against a server without it, and `verify-ca` and `verify-full` check the certificate against Node's CAs, not `~/.postgresql/root.crt` or `PGSSLROOTCERT`. A url or an `ssl` option still comes first.
- **An insert helper after a quoted schema and an unquoted table builds the insert** (#1304). In ``insert into ${ sql('s') }.t ${ sql(row) }`` or `insert into "s".t`, the quoted schema and the table were read as two words, so the row was taken for a list of identifiers and threw `x.replace is not a function`.
- **`sql.listen` keeps reconnecting when its first reconnect fails** (#1285, #1286). After the listen connection closed, it was reopened once, and if that attempt failed, as it does while a restarting server still refuses connections, nothing tried again, so `onlisten` was never called and notifications were lost. A failed reconnect is now retried after `backoff`, until it succeeds, the channel is unlistened or the pool ends.
- **A canceled query whose server never answers no longer waits forever.** `.cancel()`, `.signal()` and now `query_timeout` send a cancel request and waited for the server to end the query, so a server or network gone silent left both the query and the promise `.cancel()` returns pending until TCP gave up. This applies to every cancel, also without `query_timeout`: when the server doesn't answer within `cancel_timeout`, the connection is closed and the pool connects again. Whether the queries on it ran is unknown, so they reject with `CONNECTION_DESTROYED` (a timed out one with `QUERY_TIMEOUT`) whose `cause` is `CANCEL_UNANSWERED`, not with `57014`. The cancel request's own connection is limited by `cancel_timeout` too, and a cancel is no longer sent for a query whose result has already arrived, where it could only hit the query after it. A cancel request whose own connection fails, as over TLS to a server gone silent, no longer crashes the process with an unhandled rejection. A query that times out while it waits behind another one on its connection is canceled only after it has had its own `query_timeout` once its turn comes, instead of the moment its turn comes, when it had usually finished and the cancel stopped the next query; if the server sends nothing for `cancel_timeout` while it waits, the connection is closed. A query waiting for types to be read rejects with `QUERY_TIMEOUT` without closing its connection, and the read of array types and domains is limited by `query_timeout` too.
- **`sslrootcert`, `sslcert` and `sslkey` in a url are used** (#1308). They were sent to the server as startup parameters, so `?sslrootcert=system` failed with `unrecognized configuration parameter`. Files are read into `ca`, `cert` and `key`. As in libpq, a root certificate with `require` or `verify-ca` checks the CA but not the host name, and `verify-full` checks both, as does `ssl: true`. A file without an `sslmode` means `require`.
- **A transaction the server ends rejects with the server's error** (#1283, #1284). When a `transaction_timeout` (`25P04`), an `idle_in_transaction_session_timeout` (`25P03`) or `pg_terminate_backend` (`57P01`) ended the session, `sql.begin` rejected with `CONNECTION_CLOSED`, so a timeout or a termination looked the same as a network drop; it now rejects with the FATAL error the server sent before closing, as a query in flight already did, and a later query on that connection rejects with `CONNECTION_CLOSED` that has it as `cause`. A server restart or failover ends sessions with `57P01`, so code that retries a transaction on `CONNECTION_CLOSED` should retry on that code too. A FATAL in answer to `COMMIT` rejects with `CONNECTION_CLOSED` that has it as `cause`, as the outcome is unknown, as it is when the connection is lost during `COMMIT`.
- **A server certificate is verified against an IP host** (#1309). With `ssl: 'verify-full'` or `ssl: true` and an IP as the host, a connection upgraded to TLS checked the certificate against `localhost`, so a certificate for `localhost` from a trusted CA passed for any IP and a correct certificate for the IP failed. Direct TLS was not affected.
- **A savepoint or nested `begin` rejects when its transaction's connection is lost** (#1281, #1282). One whose callback was still running when the connection went resolved with the callback's result after the transaction had already rejected; it now rejects with the transaction's error.
- **A connection closed while the pool reads its array and domain types counts as a failed connection attempt** (#1279). Reconnecting follows `backoff` and waiting queries reject once `connect_timeout` has passed, instead of reconnecting as fast as the server accepts for as long as it keeps closing. With `connect_timeout` set to 0, null or false the pool now keeps trying for as long as it takes, as the option says, also after a refused or closed startup, which used to reject the waiting queries at once.
- A query failed by a `FATAL` error gives that error to the queries pipelined behind it as well, instead of `CONNECTION_CLOSED`.
- **A FATAL error with the severity only in the `S` field is recognised as one.** The non-localized `V` field is optional in the protocol: PostgreSQL sends it since 9.6, and a pooler that builds its own errors, such as PgBouncer, may send only the localized `S`. Such an error was not seen as FATAL, so the query, a `sql.begin` and the queries pipelined behind it rejected with `CONNECTION_CLOSED` without a `cause` instead of with the error. `error.severity` now falls back to `severity_local` when `V` is missing.
- **Each query on a connection that closes gets its own error.** They shared one error object, so every query pipelined on the connection reported the first one's `query` and `parameters`.
- **A cached prepared statement no longer keeps the query that prepared it** (#1287). Each connection's entry for a prepared statement kept that query's values and rows for as long as the statement stayed cached, up to 1,000 statements per connection, so an app with many distinct statements grew by their results until every cache was full: about 1.1 GB with 10 connections and 50-row results. They are let go once the query settles. On 4.0.0, `prepare: false` avoids it.
- **Destroying a `copy ... to stdout` stream frees the connection** (#1306). After `destroy()`, breaking out of `for await` or a failed `pipeline`, the connection stayed paused for good and the queries behind it never ran. The rest of the copy is now read and dropped, so the connection is free once the server has sent it. The query is not canceled, so in a transaction the next query still succeeds.

### Performance

- **An `ssl` object with a `ca` builds its TLS context once** (#1280). The connections made with it share one context instead of each parsing the whole `ca` list again, so with a provider's CA bundle a new connection takes about half the time and CPU, and a burst of them no longer blocks the event loop. Replacing one of the object's values, as with a renewed `cert`, builds a new context for the connections after it.
- A new statement whose untyped values are all numbers or `null` is prepared, described and run in one round trip, as one whose parameter types are all known is, since those values are written the same for any type the server picks; one with other values only the server can type is still described first, once per connection.
- Array types and domains are read when a query first meets a type the pool does not know (an oid from 16384 up), instead of when the pool starts: a pool that only uses built-in types never sends that query, and a new pool's first query costs no more than any other. The connection that met the type waits for it, read on another connection. With custom types given by name they are still read at startup, as their oids are needed before the first query. Leases and values typed as a type the pool hasn't read yet still wait for it. A read whose connection fails is retried after `backoff`, and once `connect_timeout` has passed the connections waiting for it are closed and their queries reject, as for a failed startup. `eager_types: true` reads them when the pool starts, as before.
- `timestamptz`, and `timestamp` and `date` read as UTC, are decoded straight from the bytes when they use the built-in parsers, with the text parser for anything else (BC, `infinity`, years before 1000); about 20% more rows per second for rows with timestamps.
- `bytea` and arrays of `int2`, `int4`, `int8` and `bool` are fetched in binary once a prepared statement's columns are known on the connection, when they use the built-in parsers: the values are the same as from the text, about 4.5 times faster to read for `bytea` and 3 times for an `int4[]`. A custom parser for the type or its elements, and `raw()`, still get the text.
- A connection that becomes ready while others are still opening no longer takes the queries meant for those; 50 connections opened at once each run one of 50 queries.

## v4.0.0 - 29 October 2026

v4 rewrites everything below the public API: the pool, the connection, the protocol, startup and the socket layer. Queries, helpers, transactions, cursors, COPY, listen, subscribe, large objects and the options work as in 3.4.9, apart from the changes below.

### Security

- **A NUL character in a connection parameter can no longer add parameters** (also in v3). A `database`, `user` or `connection` value such as `'db\0user\0postgres'` was sent as further startup parameters, so an app that put untrusted input there, as with a database per tenant, could be made to log in as another user where that user needs no password, or with `replication` or `options` set. A NUL in any protocol string, also in query text and identifiers, now rejects with `NUL_CHARACTER`.
- **A column named `__proto__` is an own property** (also in v3). It became the prototype of the row, so a JSON value in it, for instance from a column alias built from user input, made the row inherit its properties (`row.isAdmin`), in query results and in `sql.subscribe` rows alike.

### Upgrading from v3

The README has an [upgrade guide](./README.md#upgrading-from-v3), with a query that shows whether the change in parameter types concerns you.

- **The server decides the type of every parameter (`infer: false` by default)** (#392). v3 typed a `Date` as `timestamptz`, a boolean, a `Buffer`, a `bigint` and arrays of these from JavaScript; v4 sends them without a type and writes each value for the type the server asks for, as libpq does. `timestamptz` columns, values written to a column of their own type, strings, numbers and anything cast work as before. Outside UTC, a `Date` written to or compared with a `timestamp` or `date` column is taken as UTC instead of the session's local time, and a `timestamp` is read as UTC, so it comes back as the instant that was written whatever the time zone. A `Date` where the query doesn't decide its type, such as in `date_trunc('day', ${ date })`, needs a cast (`${ date }::timestamptz`). `infer: true` keeps v3's behaviour.
- **Runtimes.** Node.js 20 or later, Bun, and Cloudflare Workers; Deno through its Node.js compatibility. The CommonJS and Deno builds are gone: Postgres.js is an ES module, which `require` can load on Node.js 20.19 and 22.12 and later (`require('postgres').default`).
- **`sql.array()` is removed.** Pass the array as it is, with a cast where the query doesn't decide its type: `${ ids }::int[]`. Calling `sql.array()` throws `ARRAY_REMOVED`.
- **A transaction the server rolled back rejects.** When the server answers COMMIT with ROLLBACK, `sql.begin` rejects with `TRANSACTION_ROLLED_BACK`; v3 took it as a commit.
- **A released connection stays released.** A query on a reserved `sql` after `release()`, or on a transaction's `sql` after it has committed or rolled back, rejects; v3 ran it on whatever connection it then had. Releasing a reserved connection while its own `BEGIN` is still open closes it instead of returning an open transaction to the pool.
- **An unsafe `begin`** outside `sql.begin`, a reserved connection or `max: 1` rejects with `UNSAFE_TRANSACTION` and is rolled back. A query that looks like it may open a transaction runs alone on its connection, so nothing else lands in it, and any query that leaves its connection in a transaction is rolled back and rejected. v3 rejected `BEGIN` but left the transaction open. A script that opens and closes its own transaction in one query, such as a migration file with `BEGIN` and `COMMIT`, runs; v3 ran it and still rejected it.
- **A query that cannot be built or serialized inside a transaction aborts the transaction**, in `sql.begin` (#1236, #1238) or one opened by hand on a reserved connection, just as a server error would: the queries after it fail with `25P02` and a later `COMMIT` answers `ROLLBACK`. v3 skipped the query and let the rest commit.
- **Domains** that exist when the pool starts are read and written as their base type, so a domain over `int[]` comes back as an array of numbers; v3 returned the text.
- **A connection refused for too many connections (`53300`) is retried** with `backoff` until `connect_timeout` has passed, and the waiting queries reject with that error only then. Such a refusal is often momentary: connections opened at the same time against a connection limit can all be refused while the server counts them. v3 rejected the queries of the refused connection at once.
- **No host matching `target_session_attrs`** rejects with `CONNECTION_DESTROYED` instead of retrying forever.
- **An unknown authentication type rejects** with `AUTH_TYPE_NOT_IMPLEMENTED` instead of waiting for the connect timeout.
- **A replication error with no `onerror` is logged.** When the `sql.subscribe` stream fails and none of its subscriptions has an `onerror`, the error goes to `console.error` before the stream reconnects; v3 dropped it. Pass `onerror` to handle or silence it.
- **`infinity` timestamps** are `Infinity` and `-Infinity`, both ways, instead of an invalid `Date`.
- **TypeScript:** the types are an ES module with a default export and named types (`import postgres, { type Sql } from 'postgres'`). A reserved connection is no longer typed as having `begin` and `end`, which it never had.

### New

- **Scheduling across connections:** when every connection is busy, a query is pipelined on the connection where it should be done soonest, from how long each statement took before and how long what is in flight has run, and slow queries are kept together once the rest of the pool is needed for quick ones. In simulations of mixed workloads, the p99 of quick queries fell 2 to 100 times; on PostgreSQL, a 1 ms lookup no longer waits behind a report on a busy pool (p99.9 from 792 ms to 5 ms). `scheduler: false` pipelines on the busy connection with the fewest queries in flight instead; v3 went round-robin over the busy connections. With `max: 1` it is off, as there is only one connection.
- **`queue_timeout`:** seconds a query, transaction or reserve may wait for a connection before it rejects with `QUEUE_TIMEOUT`, unsent (#1036, #824).
- **`.signal(abortSignal)`** on a query: aborting rejects it if it is still waiting, or cancels it if it is running.
- **Canceling a cursor between batches stops it.** `.cancel()` or an aborted `.signal()` while the cursor's callback runs, or while an async iterator over it is between batches, fetches no more rows, closes the portal and rejects with `57014`. v3 sent a cancel request that the idle server ignored, so the cursor ran on to the end (or, arriving late, could cancel the next query).
- **``sql` and `.join(items)``** joins fragments and values with a fragment as separator, leaving out falsy items and adding spaces where missing (#807, #813).
- **Nested `sql.begin`** inside a transaction runs in a savepoint (#985).
- **`sql.rollback()`** rolls back a transaction, or the savepoint it is called in, without throwing; `sql.begin` resolves with the callback's result (#500).
- **Pipelining anywhere in a transaction** is documented and tested: queries in a `Promise.all` between awaited ones are sent together and run in the order they were made (#951).
- **Custom types by name:** `to` and `from` can be type names, looked up when the pool starts, with array types, for extension types such as pgvector (#1115, #719).
- **`using` and `await using`:** `sql` ends the pool and a reserved connection is released when it goes out of scope (#886, #1094).
- **`unref_sockets: true`** lets the process exit while connections are idle, like `allowExitOnIdle` in node-postgres (#869, #918).
- **`min`:** connections kept open once the pool is used; `idle_timeout` closes only those above it (#672).
- **`user` as a function**, called each time a connection opens, like `password`, for credentials that rotate (#881).
- **Password file:** with no password given, `PGPASSFILE` or `~/.pgpass` is read as libpq reads it (#964).
- **Named arguments:** an object in the parentheses of a function call becomes `name => value` arguments, `make_interval(${ sql({ days: 1 }) })` (#1040).
- **Errors** are documented with their fields and how to tell them apart (#1140).
- **COPY row count:** a `copy ... from stdin` writable has `count` and `command` once it has finished, with the number of rows the server copied (#465).
- **Persistent replication slots:** `slot: 'name'` keeps the slot of `sql.subscribe` across restarts and streams from where it was last confirmed. A transaction is confirmed only once its handlers have finished, a handler that fails gets its transaction delivered again, and handlers may be async: they run one after the other in commit order while the stream waits.
- **More from `sql.subscribe`:** `truncate` events, and the `lsn`, `time` and `xid` of the transaction on every change. Reconnecting retries with backoff.
- **Channel binding:** over TLS, SCRAM authenticates with SCRAM-SHA-256-PLUS (`tls-server-end-point`) when the server offers it, binding the login to the server certificate. `channel_binding` is `'prefer'` by default, `'require'` or `'disable'` as in libpq, also from the url or `PGCHANNELBINDING`; `'require'` rejects an unbound connection with `CHANNEL_BINDING_REQUIRED` (#1008).
- **Direct TLS on Node.js** with `sslnegotiation: 'direct'` (PostgreSQL 17+) is opened as TLS from the first byte and is the fastest encrypted connection.
- **Cloudflare Workers** through the `workerd` export condition, on `cloudflare:sockets`, with TLS by `startTls`.
- **`query.text` and `query.parameters`** show the text and values a query will be sent with, before it is sent.
- **`sql.stats`**: connections, opening, idle, leased and waiting, right now.
- **Tracing channels:** `postgres:query`, `postgres:connect` and `postgres:transaction` as diagnostics tracing channels, and `postgres:pool` and `postgres:notice` as plain channels, for OpenTelemetry and other tracers without an option or a wrapper. Nothing is published, and nothing costs, without a subscriber. See [Tracing](./README.md#tracing).
- **Prepared statements are prepared again when a column changes type.** A query that the statement's parameter types no longer fit fails before it runs; it is now run once more with a fresh description and the statement prepared again, outside a transaction or reserved connection. On a pool of more than one connection that holds also while other queries are in flight; with `max: 1` only for a query that is alone on the connection, so queries keep their order. v3 kept failing until the connection was replaced. Each connection reads rows and writes values only by what its own server described for the statement. When one connection sees a statement describe differently, the others prepare it again before their next use instead of trusting what they learned before.
- **`sql.close()`** closes the connections once their queries are done and leaves the pool usable.
- **Named cursors:** in a transaction or on a reserved connection every cursor has a portal of its own, so several can be open at once.
- **Stack traces** of query errors lead to the line that made the query. Only the text of that line is kept, once per place in the code, so the function that made the query is not kept alive with it (#1274, #1276).
- **`options.socket`** is also called with the host and port, and a socket can say it has done TLS itself (`negotiated: true`).
- **`onread: false`** reads through the socket stream instead of a shared buffer, should a runtime ever misbehave with it.

### Fixed

The open issues and pull requests were triaged into 33 correctness bugs, each with a regression test in the v4 suite. Among them:

- **One query on a cold pool opens one connection**, not one more for each connection that opens while the first loads types.
- **Errors:** the server's data type field is `data_type_name`; v3 set it as `'data type_name'`, with a space, and typed it as `type_name`. `JSON.stringify` of a `PostgresError` includes its message (#767, #1132).
- **Cursors:** the callback of the last batch is awaited before the cursor resolves, and a rejection from it rejects the cursor; v3 resolved without waiting and left the rejection unhandled. A callback that throws synchronously on a cursor in a transaction or on a reserved connection rejects the cursor and leaves the connection as it was; v3 gave the next query a malformed result.
- **Large objects:** `readable({ start, end })` stops at `end`; v3 ignored it and read to the end of the object.
- **Bun:** error stacks point at the calling line, as on Node; library frames were recognised only as `file://` urls.
- **Cloudflare Workers:** a TLS handshake that Workers cannot complete, most often a certificate not signed by a public CA, rejects with `TLS_HANDSHAKE_FAILED` instead of `CONNECTION_CLOSED` or `CONNECT_TIMEOUT` (#1213), and `perf_hooks` is no longer imported (#990). Writes are split into 16 KiB pieces, as Workers were reported to drop a plain connection on a larger write (#1268).
- **A statement name the server already has**, which a pooler that moves connections between clients can cause, is prepared again under a new name instead of failing with `42P05` (#960).
- **TypeScript:** `ISql` is exported for functions that take the pool, a transaction or a reserved connection (#1163, #1150); `PostgresError` is exported by name as a value as well as a type (#862, #703); nested arrays with `null` and other values in helpers (#743); a typed query with a helper inside (#958); column lists that are `string[]`, while unknown literal columns are still caught (#916); class instances and `object` as JSON (#664, #625); `null` and `false` for the timer options (#1178).
- **Helpers follow the clause they are in**, not the last keyword anywhere before them: `update t as x set ${ sql(o) }` (#974), `insert into t as x ${ sql(o) }` (#517, #774), `grant update on ${ sql(tables) }` (#1101), rows in `in (${ sql(rows) })` (#820), a column list for `insert into t ${ sql(columns) } select ...` (#769), objects in a `values` helper with picked columns, also inside a fragment (#1073, #1042), and fragments among the columns of `select ${ sql([...]) }` (#777). An insert or update helper without columns throws `NO_COLUMNS` instead of sending invalid SQL (#644). Several names outside a clause, `order by ${ sql('a', 'b') }`, become a list of identifiers; v3 threw a `TypeError`.
- **An array or a plain object written as text**, such as in a `values` list cast afterwards, is written as an array literal or as JSON instead of `1,2` or `[object Object]` (#741, #872, #765).
- **Connection urls:** bracketed IPv6 hosts (#1232), percent-encoded socket directories as hosts (#1057), `?host=` and `?port=` as libpq reads them (#984), and passwords with characters that are not percent-encoded, which are used as written (#735, #890).
- Answers can no longer reach the wrong query: after a cancel, a query that could not be built or serialized, or an error in the middle of a result, every query still gets its own answer. (A cancel that reaches the server just as its query finishes can still stop the next query on that connection; that is the protocol.)
- A transaction whose connection is lost rejects, and nothing it queued reaches the connection's next user.
- A cursor started in `sql.begin` and not awaited finishes before the transaction commits.
- Queries and transactions start in the order they were made: with `max: 1`, a query made before `sql.begin` runs before the transaction.
- While connections keep failing, queries and transactions reject at once with the connection error, each with its own error object, instead of waiting for the next attempt.
- A failed connection attempt only rejects the waiting queries when no other attempt is under way and no connection can still serve them, so a connection that is still loading types is waited for.
- A reserved connection released while its own queries are still in flight goes back to the pool only once they are answered and it is outside a transaction; otherwise it is closed.
- `connect_timeout` destroys a TCP connection that is still being opened, so the process can exit.
- A server that is ready before it has accepted the authentication is rejected with `AUTHENTICATION_INCOMPLETE`, so SCRAM cannot be skipped.
- An `onnotice` that throws during startup no longer fails the connection.
- `sql.subscribe` parses custom array types and domains like queries do.
- A custom serializer that returns something other than a string or a `Buffer` rejects its query, also in a cursor, instead of hanging the connection.
- A cursor on the pool or a reserved connection whose callback throws on the last batch, or whose column parser throws, rejects and frees its connection instead of hanging it.
- After `DEALLOCATE ALL`, a statement prepared again is not forgotten because of an older query's error.
- The same query text in schemas of different shape (a `search_path` per tenant, say) gets the rows of its own schema on every connection.
- `debug` gets the values as they are sent and the parameter types, also on the first use of a statement.
- The types of `sql.listen()` (`{ state, unlisten }`) and `sql.prepare()` (returns the name) match what they return.
- `notify` inside a transaction uses the transaction (#966).
- `null` in arrays (#1258), `Infinity` (#728), years below 100 and offsets in seconds (#1185).
- `PostgresError` from a plain message (#703) and writable stacks (#1227).
- Keywords next to helpers and fragments (#1221).
- `end()` stops connection attempts under way and settles every query; a reserved connection is never stranded.
- Array and domain types are fetched once per pool, on its first connection; if that query fails with a server error the pool carries on without them instead of asking again for every query.
- COPY under back-pressure no longer stalls, and COPY TO STDOUT to a slow consumer is no slower with the shared read buffer than without it.

### Performance

- A statement whose parameter types are all known is prepared, described and run in one round trip; one with parameters only the server can type is described first, once per connection, as in v3.
- `int2`, `int4`, `oid` and `bool` columns are decoded straight from the bytes when they use the built-in parsers; a custom parser still gets the text.
- A query on its way to a free connection goes straight to it, without the waiting queue.
- Queries hold no more per-query state than they need, so almost nothing outlives a scavenge.
- One growing buffer per connection, encoded in place and written once at the end of the tick.
- Plain and direct TLS connections read into one buffer per connection (`onread`) instead of a buffer per chunk, on Node, Bun and Deno.
- Rows, column descriptions and command tags are decoded by hand.
- Once a result shape has delivered 16 rows, its rows are read by a function compiled for that shape, which builds each row as one object literal with every column already in place (about half the CPU per row at 20 columns, about 12% less at 5). Where code generation is not allowed, rows are built as before.

### Testing

- Unit tests for the protocol, types, query building and errors (`node tests/unit`).
- A simulation that runs the real client against a fake server on a fake clock, with faults, checking that every query settles with its own answer (`node tests/simulate.js`).
- The integration suite in one file per area; CI runs it on PostgreSQL 14 to 18 and Node.js 20, 22 and 24.
- A test worker for Cloudflare Workers (`sh tests/cf/run.sh`) and a TypeScript test for the types (`cd types && npm test`).
- CI runs the unit, integration and simulation tests on Bun and Deno as well as Node.
- `npm run coverage` (`node tests/coverage.js`, `--lines` for the lines not run) runs the tests with Node's own V8 coverage and reports it per file in `src`, with no dependency; CI fails below `COVERAGE_MIN`.

## v3.2.4 - 25 May 2022
- Allow setting keep_alive: false  bee62f3
- Fix support for null in arrays - fixes #371  b04c853

## v3.2.3 - 23 May 2022
- Fix Only use setKeepAlive in Deno if available  28fbbaf
- Fix wrong helper match on multiple occurances  02f3854

#### Typescript related
- Fix Deno assertRejects compatibility (#365)  0f0af92
- Fix include missing boolean type in JSONValue union (#373)  1817387

## v3.2.2 - 15 May 2022
- Properly handle errors thrown on commit  99ddae4

## v3.2.1 - 15 May 2022
- Exclude target_session_attrs from connection obj  43f1442

## v3.2.0 - 15 May 2022
- Add `sslmode=verify-full` support  e67da29
- Add support for array of fragments  342bf55
- Add uri decode of host in url - fixes #346 1adc113
- Add passing of rest url params to connection (ootb support cockroach urls)  41ed84f
- Fix Deno partial writes  452a30d
- Fix `as` dynamic helper  3300c40
- Fix some nested fragments usage  9bfa902
- Fix missing columns on `Result` when using simple protocol - fixes #350  1e2e298
- Fix fragments in transactions - fixes #333  75914c7

#### Typescript related
- Upgrade/fix types (#357)  1e6d312
- Add optional `onlisten` callback to `listen()` on TypeScript (#360)  6b749b2
- Add implicit custom type inference (#361)  28512bf
- Fix and improve sql() helper types (#338)  c1de3d8
- Fix update query type def for `.writable()` and `.readable()` to return promises (#347)  51269ce
- Add bigint to typescript Serializable - fixes #330  f1e41c3

## v3.1.0 - 22 Apr 2022
- Add close method to close but not end connections forever  94fea8f
- Add .values() method to return rows as arrays of values  56873c2
- Support transform.undefined - fixes #314  eab71e5
- Support nested fragments values and dynamics - fixes #326  86445ca
- Fix deno close sequence  f76af24
- Fix subscribe reconnect and add onsubscribe method - fixes #315  5097345
- Deno ts fix - fixes #327  50403a1

## v3.0.6 - 19 Apr 2022
- Properly close connections in Deno  cbc6a75
- Only write end message if socket is open  13950af
- Improve query cancellation  01c2c68
- Use monotonically increasing time for timeout - fixes #316  9d7a21d
- Add support for dynamic columns with `returning` - fixes #317  04644c0
- Fix type errors in TypeScript deno projects (#313)  822fb21
- Execute forEach instantly  44e9fbe

## v3.0.5 - 6 Apr 2022
- Fix transaction execution timing  28bb0b3
- Add optional onlisten function to listen  1dc2fd2
- Fix dynamic in helper after insert #305  4d63a59

## v3.0.4 - 5 Apr 2022
- Ensure drain only dequeues if ready - fixes #303  2e5f017

## v3.0.3 - 4 Apr 2022
- Run tests with github actions  b536d0d
- Add custom socket option - fixes #284  5413f0c
- Fix sql function overload type inference (#294)  3c4e90a
- Update deno std to 0.132 and enable last tests  50762d4
- Send proper client-encoding - Fixes #288  e5b8554

## v3.0.2 - 31 Mar 2022
- Fix BigInt handling  36a70df
- Fix unsubscribing  (#300)  b6c597f
- Parse update properly with identity full - Fixes #296  3ed11e7

## v3.0.1 - 30 Mar 2022
 - Improve connection queue handling + fix leak cee1a57
 - Use publications option - fixes #295 b5ceecc
 - Throw proper query error if destroyed e148a0a
 - Transaction rejects with rethrown error - fixes #289 f7c8ae6
 - Only create origin stacktrace for tagged and debug - fixes #290 a782edf
 - Include types and readme in deno release - fixes #287 9068820
 - Disable fetch_types for Subscribe options 72e0cdb
 - Update TypeScript types with v3 changes (#293) db05836

## v3.0.0 - 24 Mar 2022
This is a complete rewrite to better support all the features that I was trying to get into v2. There are a few breaking changes from v2 beta, which some (myself included) was using in production, so I'm skipping a stable v2 release and going straight to v3.

Here are some of the new things available, but check the updated docs.
- Dynamic query builder based on raw sql
- Realtime subscribe to db changes through logical replication
- Multi-host support for High Availability setups
- Postgres input parameter types from `ParameterDescription`
- Deno support
- Cursors as async iterators
- `.describe()` to only get query input types and column definitions
- Support for Large Objects
- `max_lifetime` for connections
- Cancellation of requests
- Converted to ESM (with CJS support)
- Typescript support (Credit @minigugus)

### Breaking changes from v2 -> v3
- Cursors are always called with `Result` arrays (previously cursor 1 would return a row object, where > 1 would return an array of rows)
- `.writable()` and `.readable()` is now async (returns a Promise that resolves to the stream)
- Queries now returns a lazy promise instead of being executed immediately. This means the query won't be sent until awaited (.then, .catch, .finally is called) or until `.execute()` is manually called.
- `.stream()` is renamed to `.forEach`
- Returned results are now it's own `Result` class extending `Array` instead of an Array with extra properties (actually shouldn't be breaking unless you're doing something funny)
- Parameters are now cast using the types returned from Postgres ParameterDescription with a fallback to the previously inferred types
- Only tested with node v12 and up
- Implicit array value to multiple parameter expansion removed (use sql([...]) instead)

### Breaking changes from v1 -> v2 (v2 never moved on from beta)
- All identifiers from `sql()` in queries are now always quoted
- Undefined parameters are no longer allowed
- Rename timeout option to `idle_timeout`
- Default to 10 connections instead of number of CPUs
- Numbers that cannot be safely cast to JS Number are returned as string. This happens for eg, `select count(*)` because `count()` returns a 64 bit integer (int8), so if you know your `count()` won't be too big for a js number just cast in your query to int4 like `select count(*)::int`

## v1.0.2 - 21 Jan 2020

- Fix standard postgres user env var (#20)  cce5ad7
- Ensure url or options is not falsy  bc549b0
- Add support for dynamic password  b2ab9fb
- Fix hiding pass from options  3f76b98


## v1.0.1 - 3 Jan 2020

- Fix #3 url without db and trailing slash  45d4233
- Fix stream promise - resolve with correct result  730df2c
- Fix return value of unsafe query with multiple statements  748f198
- Fix destroy before connected  f682ca1
- Fix params usage for file() call without options  e4f12a4
- Various Performance improvements

## v1.0.0 - 22 Dec 2019

- Initial release
