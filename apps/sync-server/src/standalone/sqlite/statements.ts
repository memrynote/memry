import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'

// In exclusive locking mode SQLite retains the writer lock until close.
// Never yield inside a batch, including between the sources of a change page.
export function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec('BEGIN EXCLUSIVE')
  try {
    const result = run()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

function binding(value: unknown): SQLInputValue {
  if (value === null || typeof value === 'number' || typeof value === 'string') return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value))
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  throw new TypeError('Unsupported SQLite parameter')
}

type Result = Pick<D1Result, 'success' | 'results'> & { meta: Pick<D1Meta, 'changes'> }

class Statement {
  constructor(
    readonly db: DatabaseSync,
    private readonly query: StatementSync,
    private readonly args: SQLInputValue[] = []
  ) {}

  bind(...values: unknown[]) {
    return new Statement(this.db, this.query, values.map(binding))
  }

  async first(column?: string) {
    const row = this.query.get(...this.args)
    if (!row) return null
    if (column === undefined) return row
    if (!(column in row)) throw new Error('Unknown SQLite result column')
    return row[column]
  }

  async run() {
    return this.execute()
  }

  async all() {
    return this.execute()
  }

  execute(): Result {
    if (!this.query.columns().length) {
      const { changes } = this.query.run(...this.args)
      return { success: true, results: [], meta: { changes: Number(changes) } }
    }
    // changes() alone retains the previous write count across SELECTs.
    const counts = this.db.prepare('SELECT total_changes() AS total, changes() AS changes')
    const before = counts.get()
    const results = this.query.all(...this.args)
    const after = counts.get()
    const changes = before?.total === after?.total ? 0 : Number(after?.changes)
    return { success: true, results, meta: { changes } }
  }
}

type Query = Pick<Statement, 'first' | 'run' | 'all'>
type Prepared = Query & { bind(...values: unknown[]): Query }

export function handlerDatabase(db: DatabaseSync): D1Database {
  const adapter = {
    prepare: (sql: string): Prepared => new Statement(db, db.prepare(sql)),
    async batch(statements: D1PreparedStatement[]) {
      return transaction(db, () =>
        statements.map((statement) => {
          if (!(statement instanceof Statement) || statement.db !== db)
            throw new Error('SQLite batch spans multiple stores')
          return statement.execute()
        })
      )
    }
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Shared handlers use only prepared queries, batches and meta.changes, not Cloud sessions or analytics.
  return adapter as D1Database
}
