import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

// Supabase loads pg-safeupdate for API calls: an UPDATE or DELETE without WHERE fails there ("UPDATE requires a WHERE
// clause") although it works on a plain Postgres, so the schema tests cannot see it.
test('no UPDATE or DELETE without WHERE in the migrations', () => {
  const dir = new URL('../supabase/migrations/', import.meta.url);
  const bad = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql'))) {
    const sql = readFileSync(new URL(f, dir), 'utf8').replace(/--[^\n]*/g, '');
    for (const m of sql.matchAll(/\b(update\s+[\w.]+(\s+\w+)?\s+set\b|delete\s+from\b)[^;]*;/gi)) if (!/\bwhere\b/i.test(m[0])) bad.push(`${f}: ${m[0].slice(0, 80)}`);
  }
  assert.deepEqual(bad, []);
});
