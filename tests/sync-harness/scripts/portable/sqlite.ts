import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'

class Statement {
  constructor(
    private readonly query: StatementSync,
    private readonly args: SQLInputValue[] = []
  ) {}

  bind(...values: (SQLInputValue | ArrayBuffer)[]) {
    return new Statement(
      this.query,
      values.map((value) => (value instanceof ArrayBuffer ? new Uint8Array(value) : value))
    )
  }

  async first() {
    return this.query.get(...this.args) ?? null
  }

  async run() {
    return this.execute()
  }

  async all() {
    return this.execute()
  }

  execute() {
    if (this.query.columns().length) {
      return { results: this.query.all(...this.args) }
    }
    const { changes } = this.query.run(...this.args)
    return { results: [], meta: { changes } }
  }
}

export function sqlite(db: DatabaseSync) {
  return {
    prepare: (sql: string) => new Statement(db.prepare(sql)),
    async batch(statements: Statement[]) {
      // No await between BEGIN and COMMIT, including for mixed feed reads.
      db.exec('BEGIN IMMEDIATE')
      try {
        const result = statements.map((statement) => statement.execute())
        db.exec('COMMIT')
        return result
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
  }
}
