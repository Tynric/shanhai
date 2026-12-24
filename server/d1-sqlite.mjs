export function createD1(sqlite) {
  function statement(sql, params = []) {
    return {
      bind(...args) {
        return statement(sql, args);
      },
      async first() {
        return sqlite.prepare(sql).get(...params) ?? null;
      },
      async all() {
        return { results: sqlite.prepare(sql).all(...params) };
      },
      async run() {
        const info = sqlite.prepare(sql).run(...params);
        return { success: true, meta: { changes: info.changes } };
      }
    };
  }
  return {
    prepare(sql) {
      return statement(sql);
    }
  };
}
