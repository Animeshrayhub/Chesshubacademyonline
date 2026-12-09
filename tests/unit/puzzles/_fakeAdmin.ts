/**
 * A small in-memory stand-in for the Supabase admin client, rich enough for the puzzle code:
 * eq / neq / in / is / like / not / gte / lt / lte filters, order, limit, single/maybeSingle,
 * insert (with a per-table check, e.g. the unique-per-day index), update, upsert, delete and
 * `select(..., { count: 'exact', head: true })`. It never touches the network.
 *
 * `like` follows PostgREST: `*` is the wildcard.
 */
type Row = Record<string, any>;

let uuidCounter = 0;
export function uid(): string {
  uuidCounter += 1;
  return `10000000-0000-4000-8000-${String(uuidCounter).padStart(12, '0')}`;
}

function likeToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\%_]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 's');
}

export class FakeAdmin {
  tables: Record<string, Row[]> = {};
  /** Refuse a write like a CHECK / UNIQUE constraint would: return an error object, or null to allow. */
  checks: Record<string, (row: Row, all: Row[]) => any | null> = {};
  /** Make every select on a table fail (e.g. an unreadable table). */
  selectErrors: Record<string, any> = {};
  /** Make upserts on a table fail (PostgREST cannot upsert on an expression index). */
  upsertErrors: Record<string, any> = {};
  /** Runs right before an update is applied — simulates another instance writing first. */
  beforeUpdate?: (table: string) => void;
  log: Array<{ table: string; op: string }> = [];

  reset() {
    this.tables = {};
    this.checks = {};
    this.selectErrors = {};
    this.upsertErrors = {};
    this.beforeUpdate = undefined;
    this.log = [];
  }

  seed(table: string, rows: Row[]) {
    this.tables[table] = rows.map((r) => ({ ...r }));
  }

  rows(table: string): Row[] {
    return (this.tables[table] ??= []);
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
  private head_ = false;
  private count_ = false;
  private order_: { col: string; asc: boolean } | null = null;
  private limit_: number | null = null;
  private conflictCol?: string;

  constructor(private db: FakeAdmin, private table: string) {}

  select(_cols?: string, opts?: { count?: string; head?: boolean }) {
    if (this.op !== 'select') this.wantRows = true;
    if (opts?.count) this.count_ = true;
    if (opts?.head) this.head_ = true;
    return this;
  }
  insert(p: any) { this.op = 'insert'; this.payload = p; return this; }
  upsert(p: any, o?: { onConflict?: string }) { this.op = 'upsert'; this.payload = p; this.conflictCol = o?.onConflict; return this; }
  update(p: any) { this.op = 'update'; this.payload = p; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(col: string, val: any) { this.filters.push((r) => r[col] === val); return this; }
  neq(col: string, val: any) { this.filters.push((r) => r[col] !== val); return this; }
  is(col: string, val: any) { this.filters.push((r) => (r[col] ?? null) === val); return this; }
  in(col: string, vals: any[]) { this.filters.push((r) => vals.includes(r[col])); return this; }
  gte(col: string, val: any) { this.filters.push((r) => r[col] != null && r[col] >= val); return this; }
  lte(col: string, val: any) { this.filters.push((r) => r[col] != null && r[col] <= val); return this; }
  lt(col: string, val: any) { this.filters.push((r) => r[col] != null && r[col] < val); return this; }
  like(col: string, pattern: string) {
    const re = likeToRegex(pattern);
    this.filters.push((r) => typeof r[col] === 'string' && re.test(r[col]));
    return this;
  }
  not(col: string, op: string, val: any) {
    if (op === 'like') {
      const re = likeToRegex(val);
      // SQL: NULL NOT LIKE x is NULL (not true) — a null column never matches
      this.filters.push((r) => typeof r[col] === 'string' && !re.test(r[col]));
    } else if (op === 'is') {
      this.filters.push((r) => (r[col] ?? null) !== val);
    } else if (op === 'in') {
      this.filters.push((r) => !String(val).replace(/[()]/g, '').split(',').includes(String(r[col])));
    } else {
      throw new Error(`fake not(${op}) not supported`);
    }
    return this;
  }
  order(col: string, o?: { ascending?: boolean }) { this.order_ = { col, asc: o?.ascending !== false }; return this; }
  limit(n: number) { this.limit_ = n; return this; }
  single() { this.single_ = true; return this; }
  maybeSingle() { this.maybe_ = true; return this; }

  then<R1 = any, R2 = never>(onF?: ((v: any) => R1 | PromiseLike<R1>) | null, onR?: ((e: any) => R2 | PromiseLike<R2>) | null) {
    return Promise.resolve(this.exec()).then(onF, onR);
  }

  private exec(): { data: any; error: any; count?: number } {
    const rows = this.db.rows(this.table);
    this.db.log.push({ table: this.table, op: this.op });
    const matches = () => rows.filter((r) => this.filters.every((f) => f(r)));

    let data: any;
    if (this.op === 'select') {
      const selErr = this.db.selectErrors[this.table];
      if (selErr) return { data: null, error: selErr };
      let m = matches();
      if (this.order_) {
        const { col, asc } = this.order_;
        m = [...m].sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (asc ? 1 : -1));
      }
      if (this.limit_ != null) m = m.slice(0, this.limit_);
      if (this.count_ && this.head_) return { data: null, error: null, count: m.length };
      data = m.map((r) => ({ ...r }));
    } else if (this.op === 'insert' || this.op === 'upsert') {
      if (this.op === 'upsert') {
        const e = this.db.upsertErrors[this.table];
        if (e) return { data: null, error: e };
      }
      const incoming = Array.isArray(this.payload) ? this.payload : [this.payload];
      const inserted: Row[] = [];
      for (const p of incoming) {
        // PostgREST upsert with a plain-column `onConflict`: an existing row with the same value is
        // updated in place (only the sent columns change), not duplicated.
        const col = this.op === 'upsert' && this.conflictCol && /^\w+$/.test(this.conflictCol) ? this.conflictCol : null;
        const existing = col && p[col] != null ? rows.find((r) => r[col] === p[col]) : undefined;
        if (existing) {
          const err = this.db.checks[this.table]?.({ ...existing, ...p }, rows.filter((x) => x !== existing));
          if (err) return { data: null, error: err };
          Object.assign(existing, p);
          inserted.push({ ...existing });
          continue;
        }
        const row = { id: p.id ?? uid(), created_at: new Date().toISOString(), ...p };
        const err = this.db.checks[this.table]?.(row, rows);
        if (err) return { data: null, error: err };
        rows.push(row);
        inserted.push({ ...row });
      }
      data = inserted;
    } else if (this.op === 'update') {
      this.db.beforeUpdate?.(this.table);
      const hit = matches();
      for (const r of hit) {
        const err = this.db.checks[this.table]?.({ ...r, ...this.payload }, rows.filter((x) => x !== r));
        if (err) return { data: null, error: err };
      }
      for (const r of hit) Object.assign(r, this.payload);
      data = this.wantRows ? hit.map((r) => ({ ...r })) : null;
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

export const fakeAdmin = new FakeAdmin();

/** The `=== CHESSHUB_STATS ===` block as the app writes it, for seeding. */
export function notesWith(stats: Record<string, any>, preamble = ''): string {
  // The app always writes `rev` first (serializeStudentStats); seed the same shape.
  const { rev, ...rest } = stats;
  const body = JSON.stringify(rev === undefined ? rest : { rev, ...rest });
  return preamble ? `${preamble}\n\n=== CHESSHUB_STATS ===\n${body}` : `=== CHESSHUB_STATS ===\n${body}`;
}
