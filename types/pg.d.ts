import type { EventEmitter } from 'node:events'
import type { Duplex } from 'node:stream'
import type { ConnectionOptions } from 'node:tls'
import { PostgresError, type Notice } from './index.js'

export interface TypeParsers {
  getTypeParser(oid: number, format?: 'text' | 'binary'): (value: any) => any
}

export interface ClientConfig {
  user?: string | undefined
  database?: string | undefined
  password?: string | (() => string | Promise<string>) | undefined
  port?: number | undefined
  host?: string | undefined
  connectionString?: string | undefined
  keepAlive?: boolean | undefined
  keepAliveInitialDelayMillis?: number | undefined
  stream?: (() => Duplex) | undefined
  ssl?: boolean | ConnectionOptions | undefined
  sslnegotiation?: 'postgres' | 'direct' | undefined
  /** false turns channel binding off; it is used when the server has it @default true */
  enableChannelBinding?: boolean | undefined
  statement_timeout?: false | number | undefined
  lock_timeout?: number | undefined
  idle_in_transaction_session_timeout?: number | undefined
  /** Milliseconds before a query is canceled and rejects */
  query_timeout?: number | undefined
  application_name?: string | undefined
  fallback_application_name?: string | undefined
  connectionTimeoutMillis?: number | undefined
  types?: TypeParsers | undefined
  options?: string | undefined
  /**
   * Sends queries without waiting for the answers to those before them. Unlike in pg, `pool.query` does too
   * @default false
   */
  pipeline?: boolean | undefined
  /** Prepares the queries with parameters that have no name too. Not an option of pg @default false */
  prepare?: boolean | undefined
}

export interface PoolConfig extends ClientConfig {
  max?: number | undefined
  min?: number | undefined
  idleTimeoutMillis?: number | undefined
  maxLifetimeSeconds?: number | undefined
  allowExitOnIdle?: boolean | undefined
  /** Runs on each new connection before the pool uses it */
  onConnect?: ((client: ClientBase) => unknown) | undefined
}

export interface Defaults extends ClientConfig {
  parseInt8?: boolean | undefined
  parseInputDatesAsUTC?: boolean | undefined
}

export interface QueryConfig {
  text: string
  values?: readonly any[] | undefined
  /** Prepares the query */
  name?: string | undefined
  types?: TypeParsers | undefined
  queryMode?: 'extended' | undefined
  query_timeout?: number | undefined
}

export interface QueryArrayConfig extends QueryConfig {
  rowMode: 'array'
}

export interface FieldDef {
  name: string
  tableID: number
  columnID: number
  dataTypeID: number
  format: string
}

export interface QueryResultRow {
  [column: string]: any
}

export interface QueryResult<R = any> {
  command: string | null
  rowCount: number | null
  oid: number | null
  rows: R[]
  fields: FieldDef[]
}

export type QueryArrayResult<R extends any[] = any[]> = QueryResult<R>

export interface Notification {
  channel: string
  payload: string
  processId: number
}

interface Queryable {
  query<R extends any[] = any[]>(config: QueryArrayConfig, values?: readonly any[]): Promise<QueryArrayResult<R>>
  query<R extends QueryResultRow = any>(query: string | QueryConfig, values?: readonly any[]): Promise<QueryResult<R>>
}

export interface ClientBase extends EventEmitter, Queryable {
  readonly processID: number | null
  readonly pipeline: boolean
  escapeIdentifier(value: string): string
  escapeLiteral(value: string): string
  on(event: 'error', listener: (error: Error) => void): this
  on(event: 'end', listener: () => void): this
  on(event: 'notice', listener: (notice: Notice) => void): this
  on(event: 'notification', listener: (notification: Notification) => void): this
}

export interface PoolClient extends ClientBase {
  /** Gives the client back to the pool. With an error or true its connection is closed */
  release(error?: Error | boolean): void
}

export interface Client extends ClientBase {}
export class Client {
  constructor(config?: string | ClientConfig)
  connect(): Promise<this>
  end(): Promise<void>
}

export interface Pool extends EventEmitter, Queryable {}
export class Pool {
  constructor(config?: PoolConfig)
  readonly totalCount: number
  readonly idleCount: number
  readonly waitingCount: number
  readonly ending: boolean
  readonly ended: boolean
  readonly options: PoolConfig & { max: number }
  connect(): Promise<PoolClient>
  end(): Promise<void>
  on(event: 'connect' | 'acquire' | 'remove', listener: (client: PoolClient) => void): this
  on(event: 'release' | 'error', listener: (error: Error, client: PoolClient) => void): this
}

export const types: TypeParsers & {
  builtins: Record<string, number>
  setTypeParser(oid: number, parse: (value: string) => any): void
  setTypeParser(oid: number, format: 'text' | 'binary', parse: (value: any) => any): void
}
export const defaults: Defaults
export function escapeIdentifier(value: string): string
export function escapeLiteral(value: string): string
export { PostgresError as DatabaseError }

declare const pg: {
  Pool: typeof Pool
  Client: typeof Client
  types: typeof types
  defaults: Defaults
  DatabaseError: typeof PostgresError
  escapeIdentifier: typeof escapeIdentifier
  escapeLiteral: typeof escapeLiteral
}
export default pg
