import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

const SUPABASE_MIGRATION_PATH = resolve(
  process.cwd(),
  "supabase/migrations/20260924_initial_schema.sql",
);
const SQLITE_MIGRATIONS_DIR = resolve(process.cwd(), "migrations");

const supabaseSql = readFileSync(SUPABASE_MIGRATION_PATH, "utf-8");

function extractCreatedPublicTables(sql: string): string[] {
  const matches = [...sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?public\.([a-z_]+)/gi)];
  return matches.map((m) => m[1].toLowerCase());
}

function extractRlsEnabledTables(sql: string): Set<string> {
  const matches = [
    ...sql.matchAll(/ALTER\s+TABLE\s+public\.([a-z_]+)\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/gi),
  ];
  return new Set(matches.map((m) => m[1].toLowerCase()));
}

function extractPoliciesByTable(sql: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const policyBlocks = sql.split(/(?=CREATE\s+POLICY\s+)/i).slice(1);
  for (const block of policyBlocks) {
    const onMatch = block.match(/ON\s+public\.([a-z_]+)/i);
    if (!onMatch) continue;
    const table = onMatch[1].toLowerCase();
    const list = map.get(table) ?? [];
    list.push(block);
    map.set(table, list);
  }
  return map;
}

test("Supabase Migration: all CREATE TABLE and CREATE INDEX statements are idempotent", () => {
  const createTables = [...supabaseSql.matchAll(/CREATE\s+TABLE\s+(?!IF\s+NOT\s+EXISTS)/gi)];
  assert.equal(createTables.length, 0, "All CREATE TABLE statements must use IF NOT EXISTS");

  const createIndexes = [
    ...supabaseSql.matchAll(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?!IF\s+NOT\s+EXISTS)/gi),
  ];
  assert.equal(createIndexes.length, 0, "All CREATE INDEX statements must use IF NOT EXISTS");

  const tables = extractCreatedPublicTables(supabaseSql);
  for (const expected of [
    "profiles",
    "agents",
    "verification_runs",
    "requirements",
    "claims",
    "evidence",
    "verdicts",
    "corrections",
  ]) {
    assert.ok(tables.includes(expected), `Expected table public.${expected} to be defined`);
  }
});

test("Supabase RLS: every public table enables Row Level Security", () => {
  const tables = extractCreatedPublicTables(supabaseSql);
  const rlsTables = extractRlsEnabledTables(supabaseSql);

  for (const table of tables) {
    assert.ok(
      rlsTables.has(table),
      `Table public.${table} must have ENABLE ROW LEVEL SECURITY`,
    );
  }
});

test("Supabase RLS: every table enforces auth.uid() tenant isolation without permissive USING (true)", () => {
  const tables = extractCreatedPublicTables(supabaseSql);
  const policiesByTable = extractPoliciesByTable(supabaseSql);

  for (const table of tables) {
    const policies = policiesByTable.get(table) ?? [];
    assert.ok(
      policies.length >= 2,
      `Expected at least SELECT + INSERT RLS policies on public.${table}, found ${policies.length}`,
    );

    for (const policy of policies) {
      assert.ok(
        /auth\.uid\(\)/i.test(policy),
        `RLS policy on public.${table} must scope access with auth.uid(): ${policy.slice(0, 120)}`,
      );
      assert.ok(
        !/USING\s*\(\s*true\s*\)/i.test(policy),
        `RLS policy on public.${table} must not allow unrestricted USING (true)`,
      );
    }
  }
});

test("Supabase Schema: foreign key references target auth.users or defined public tables", () => {
  const definedTables = new Set(extractCreatedPublicTables(supabaseSql));
  const fkRefs = [...supabaseSql.matchAll(/REFERENCES\s+(auth|public)\.([a-z_]+)\s*\(/gi)];
  assert.ok(fkRefs.length > 0, "Expected foreign key constraints in Supabase schema");

  for (const [, schema, targetTable] of fkRefs) {
    if (schema.toLowerCase() === "auth") {
      assert.equal(targetTable.toLowerCase(), "users");
    } else {
      assert.ok(
        definedTables.has(targetTable.toLowerCase()),
        `Foreign key references unknown public table: public.${targetTable}`,
      );
    }
  }
});

test("Local SQL migrations directory contains ordered non-empty SQL files", () => {
  const files = readdirSync(SQLITE_MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  assert.ok(files.length >= 2, "Expected at least 2 SQL migration files in migrations/");

  for (const file of files) {
    const content = readFileSync(resolve(SQLITE_MIGRATIONS_DIR, file), "utf-8").trim();
    assert.ok(content.length > 0, `Migration file ${file} must not be empty`);
    assert.ok(/CREATE\s+TABLE/i.test(content), `Migration file ${file} should contain DDL`);
  }
});
