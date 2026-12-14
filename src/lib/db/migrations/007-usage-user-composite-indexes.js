// A table missing here (partial/legacy DB) gets the same index later from
// syncSchemaFromTables(), so "no such table" is safe to skip; other errors still throw.
const INDEXES = [
  "CREATE INDEX IF NOT EXISTS idx_uh_user_ts ON usageHistory(userId, timestamp DESC)",
  "CREATE INDEX IF NOT EXISTS idx_rd_user_ts ON requestDetails(userId, timestamp DESC)",
];

export default {
  version: 7,
  name: "usage-user-composite-indexes",
  up(db) {
    for (const sql of INDEXES) {
      try {
        db.exec(sql);
      } catch (err) {
        if (!/no such table/i.test(String(err?.message))) throw err;
      }
    }
  },
};
