/**
 * A tiny stateful stand-in for the Supabase admin client, just rich enough for the classroom
 * server code: eq / is / in filters, insert (with primary-key collisions), update (with the
 * filtered `update().eq().select()` that the compare-and-swap relies on), and select.
 * It never touches the network.
 */
type Row = Record<string, any>;

let uuidCounter = 0;
export function fakeUuid(): string {
  uuidCounter += 1;
  return `00000000-0000-4000-8000-${String(uuidCounter).padStart(12, '0')}`;
}

export class FakeDb {
  tables: Record<string, Row[]> = {};
  /** Throw this (as `{ data: null, error }`) from inserts into a table. */
  insertErrors: Record<string, any> = {};
  /**
   * A table CHECK constraint: called with the row about to be written (insert, or the row as it would
   * look after an update); return an error object to refuse the write — exactly like Postgres does.
   */
  checks: Record<string, (row: Row) => any | null> = {};
  /** Make every select on a table fail (e.g. to simulate an unreadable table). */
  selectErrors: Record<string, any> = {};
  /** Runs right before an update is applied — lets a test simulate another instance writing first. */
  beforeUpdate?: (table: string) => void;
  log: Array<{ table: string; op: string }> = [];

  reset() {
    this.tables = {};
    this.insertErrors = {};
    this.checks = {};
    this.selectErrors = {};
    this.beforeUpdate = undefined;
    this.log = [];
  }

  seed(table: string, rows: Row[]) {
    this.tables[table] = rows.map((r) => ({ ...r }));
  }

  from(table: string) {
    return new Query(this, table);
  }
}

class Query implements PromiseLike<any> {
  private op: 'select' | 'insert' | 'update' | 'delete' | 'upsert' = 'select';
  private filters: Array<(r: Row) => boolean> = [];
  private payload: any;
  private wantRows = false;
  private single_ = false;
  private maybe_ = false;

  constructor(private db: FakeDb, private table: string) {}

  select(_cols?: string) {
    if (this.op !== 'select') this.wantRows = true;
    return this;
  }
  insert(p: any) { this.op = 'insert'; this.payload = p; return this; }
  upsert(p: any) { this.op = 'upsert'; this.payload = p; return this; }
  update(p: any) { this.op = 'update'; this.payload = p; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(col: string, val: any) { this.filters.push((r) => r[col] === val); return this; }
  is(col: string, val: any) { this.filters.push((r) => (r[col] ?? null) === val); return this; }
  in(col: string, vals: any[]) { this.filters.push((r) => vals.includes(r[col])); return this; }
  /** PostgREST `or("a.eq.1,b.eq.2")` — only the `eq` form the app uses. */
  or(expr: string) {
    const parts = expr.split(',').map((p) => p.split('.eq.'));
    this.filters.push((r) => parts.some(([col, val]) => String(r[col]) === val));
    return this;
  }
  order() { return this; }
  limit() { return this; }
  single() { this.single_ = true; return this; }
  maybeSingle() { this.maybe_ = true; return this; }

  then<R1 = any, R2 = never>(onF?: ((v: any) => R1 | PromiseLike<R1>) | null, onR?: ((e: any) => R2 | PromiseLike<R2>) | null) {
    return Promise.resolve(this.exec()).then(onF, onR);
  }

  private exec(): { data: any; error: any } {
    const rows = (this.db.tables[this.table] ??= []);
    this.db.log.push({ table: this.table, op: this.op });
    const matches = () => rows.filter((r) => this.filters.every((f) => f(r)));

    let data: any;
    if (this.op === 'select') {
      const selErr = this.db.selectErrors[this.table];
      if (selErr) return { data: null, error: selErr };
      data = matches();
    } else if (this.op === 'insert' || this.op === 'upsert') {
      const err = this.db.insertErrors[this.table];
      if (err) return { data: null, error: err };
      const incoming = Array.isArray(this.payload) ? this.payload : [this.payload];
      const inserted: Row[] = [];
      for (const p of incoming) {
        if (p.id && rows.some((r) => r.id === p.id)) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
        }
        const row = { id: p.id ?? fakeUuid(), created_at: new Date().toISOString(), ...p };
        const checkErr = this.db.checks[this.table]?.(row);
        if (checkErr) return { data: null, error: checkErr };
        rows.push(row);
        inserted.push(row);
      }
      data = inserted;
    } else if (this.op === 'update') {
      this.db.beforeUpdate?.(this.table);
      const hit = matches();
      for (const r of hit) {
        const checkErr = this.db.checks[this.table]?.({ ...r, ...this.payload });
        if (checkErr) return { data: null, error: checkErr };
      }
      for (const r of hit) Object.assign(r, this.payload);
      data = this.wantRows ? hit : null;
    } else {
      const hit = matches();
      this.db.tables[this.table] = rows.filter((r) => !hit.includes(r));
      data = this.wantRows ? hit : null;
    }

    if (this.single_ || this.maybe_) {
      const first = Array.isArray(data) ? data[0] ?? null : data;
      if (this.single_ && !first) return { data: null, error: { message: 'no rows' } };
      return { data: first, error: null };
    }
    return { data, error: null };
  }
}

export const db = new FakeDb();
