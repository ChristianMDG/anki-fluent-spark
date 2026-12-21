import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import { isMissingColumnError } from "./postgrest-errors";

describe("PostgREST missing column detection", () => {
  test("detects Postgres undefined-column and schema-cache errors", () => {
    assert.equal(
      isMissingColumnError({
        code: "42703",
        message: "column cards.source_type does not exist",
      }),
      true,
    );
    assert.equal(
      isMissingColumnError({
        code: "PGRST204",
        message: "Could not find the 'source_context' column of 'cards' in the schema cache",
      }),
      true,
    );
    assert.equal(isMissingColumnError({ message: "column cards.source_ref does not exist" }), true);
  });

  test("ignores unrelated errors and non-error values", () => {
    assert.equal(isMissingColumnError({ code: "23505", message: "duplicate key value" }), false);
    assert.equal(isMissingColumnError({ message: "permission denied" }), false);
    assert.equal(isMissingColumnError(null), false);
    assert.equal(isMissingColumnError("column does not exist"), false);
  });
});
