import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const migrationPath = fileURLToPath(
  new URL("../../drizzle/migrations/0009_pronunciation_practice_sessions.sql", import.meta.url),
);
const USER_A = "11111111-1111-1111-1111-111111111111";
const USER_B = "22222222-2222-2222-2222-222222222222";

function commandAvailable(command: string, args: string[]): boolean {
  const result = spawnSync(command, args, { stdio: "ignore", timeout: 15_000 });
  return result.status === 0;
}

const skipReason = (() => {
  if (!commandAvailable("docker", ["info"])) return "Docker daemon is not available.";
  if (!commandAvailable("docker", ["image", "inspect", "postgres:17"])) {
    return "Docker image postgres:17 is not available locally.";
  }
  return undefined;
})();

function runPsql(container: string, sql: string) {
  return spawnSync(
    "docker",
    [
      "exec",
      "-i",
      container,
      "psql",
      "-U",
      "postgres",
      "-d",
      "history_test",
      "-v",
      "ON_ERROR_STOP=1",
      "-X",
      "-q",
      "-t",
      "-A",
    ],
    { input: sql, encoding: "utf8", timeout: 30_000 },
  );
}

function expectSqlSuccess(container: string, sql: string): string {
  const result = runPsql(container, sql);
  assert.equal(result.status, 0, `psql failed: ${result.stderr || ""}\n${result.stdout || ""}`);
  return (result.stdout ?? "").trim();
}

function expectSqlFailure(container: string, sql: string, message: RegExp): void {
  const result = runPsql(container, sql);
  assert.notEqual(result.status, 0, "expected psql to fail");
  assert.match(`${result.stderr ?? ""}\n${result.stdout ?? ""}`, message);
}

/**
 * Real PostgreSQL RLS integration check for migration 0009.
 *
 * This uses a local disposable PostgreSQL 17 container when Docker is present;
 * otherwise the test is skipped explicitly rather than reporting a false pass.
 * It validates idempotent migration replay, owner-only SELECT/INSERT, duplicate
 * client event rejection and denied UPDATE/DELETE for authenticated users.
 */
describe("Pronunciation practice sessions PostgreSQL RLS", () => {
  test(
    "migration is idempotent and enforces owner isolation and idempotency",
    { skip: skipReason, timeout: 120_000 },
    () => {
      const container = `pronunciation-rls-${randomUUID().slice(0, 8)}`;
      const started = spawnSync(
        "docker",
        [
          "run",
          "-d",
          "--name",
          container,
          "-e",
          "POSTGRES_PASSWORD=test",
          "-e",
          "POSTGRES_DB=history_test",
          "postgres:17",
        ],
        { encoding: "utf8", timeout: 30_000 },
      );
      assert.equal(started.status, 0, started.stderr);

      try {
        // The official postgres entrypoint briefly runs a temporary server
        // during initialization, then restarts it. Wait for a stable connection
        // rather than accepting the first pg_isready response.
        let ready = false;
        for (let attempt = 0; attempt < 40 && !ready; attempt += 1) {
          const first = runPsql(container, "SELECT 1;");
          if (first.status === 0) {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 750);
            const second = runPsql(container, "SELECT 1;");
            ready = second.status === 0;
          }
          if (!ready) {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
          }
        }
        assert.equal(ready, true, "PostgreSQL container did not become ready");

        expectSqlSuccess(
          container,
          `
          CREATE ROLE authenticated NOLOGIN;
          CREATE ROLE service_role NOLOGIN;
          CREATE SCHEMA auth;
          CREATE TABLE auth.users (id uuid PRIMARY KEY);
          CREATE FUNCTION auth.uid() RETURNS uuid
            LANGUAGE sql STABLE
            AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
          GRANT USAGE ON SCHEMA auth TO authenticated;
          GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
          INSERT INTO auth.users (id) VALUES ('${USER_A}'), ('${USER_B}');
          `,
        );

        const migration = readFileSync(migrationPath, "utf8");
        expectSqlSuccess(container, migration);
        // Replaying the migration must remain non-destructive and idempotent.
        expectSqlSuccess(container, migration);

        const userAInsert = expectSqlSuccess(
          container,
          `
          SET ROLE authenticated;
          SET request.jwt.claim.sub = '${USER_A}';
          INSERT INTO public.pronunciation_practice_sessions
            (user_id, client_event_id, word, lexical_outcome, selected_accent)
          VALUES
            ('${USER_A}', 'evt-a-1', 'thoroughly', 'recognized_correctly', 'general_american');
          SELECT count(*) FROM public.pronunciation_practice_sessions;
          `,
        );
        assert.match(userAInsert, /1$/);

        expectSqlFailure(
          container,
          `
          SET ROLE authenticated;
          SET request.jwt.claim.sub = '${USER_A}';
          INSERT INTO public.pronunciation_practice_sessions
            (user_id, client_event_id, word, lexical_outcome)
          VALUES
            ('${USER_B}', 'evt-cross-user', 'covert', 'recognized_correctly');
          `,
          /row-level security policy/i,
        );

        const userBIsolated = expectSqlSuccess(
          container,
          `
          SET ROLE authenticated;
          SET request.jwt.claim.sub = '${USER_B}';
          SELECT count(*) FROM public.pronunciation_practice_sessions;
          `,
        );
        assert.match(userBIsolated, /0$/);

        const userBInsert = expectSqlSuccess(
          container,
          `
          SET ROLE authenticated;
          SET request.jwt.claim.sub = '${USER_B}';
          INSERT INTO public.pronunciation_practice_sessions
            (user_id, client_event_id, word, lexical_outcome)
          VALUES
            ('${USER_B}', 'evt-b-1', 'particularly', 'inconclusive');
          SELECT count(*) FROM public.pronunciation_practice_sessions;
          `,
        );
        assert.match(userBInsert, /1$/);

        expectSqlFailure(
          container,
          `
          SET ROLE authenticated;
          SET request.jwt.claim.sub = '${USER_A}';
          INSERT INTO public.pronunciation_practice_sessions
            (user_id, client_event_id, word, lexical_outcome)
          VALUES
            ('${USER_A}', 'evt-a-1', 'thoroughly', 'recognized_correctly');
          `,
          /duplicate key value violates unique constraint/i,
        );

        expectSqlFailure(
          container,
          `
          SET ROLE authenticated;
          SET request.jwt.claim.sub = '${USER_A}';
          UPDATE public.pronunciation_practice_sessions SET word = 'changed';
          `,
          /permission denied for table pronunciation_practice_sessions/i,
        );

        expectSqlFailure(
          container,
          `
          SET ROLE authenticated;
          SET request.jwt.claim.sub = '${USER_A}';
          DELETE FROM public.pronunciation_practice_sessions;
          `,
          /permission denied for table pronunciation_practice_sessions/i,
        );
      } finally {
        spawnSync("docker", ["rm", "-f", container], {
          stdio: "ignore",
          timeout: 30_000,
        });
      }
    },
  );
});
