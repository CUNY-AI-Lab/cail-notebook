import { describe, expect, it } from "vitest";
import { ADMIN_LIMITS, isAdmin, limitsFor } from "../worker/src/limits";
import type { Env } from "../worker/src/env";

const ADMIN = "cail-0123456789abcdef0123456789abcdef";
const OTHER = "cail-fedcba9876543210fedcba9876543210";

describe("admin limits", () => {
  it("reads only well-formed CAIL subjects from the list", () => {
    expect(isAdmin({ ADMIN_SUBJECTS: ` ${ADMIN},,junk ` }, ADMIN)).toBe(true);
    expect(isAdmin({ ADMIN_SUBJECTS: ADMIN }, OTHER)).toBe(false);
    expect(isAdmin({ ADMIN_SUBJECTS: "junk" }, "junk")).toBe(false);
    expect(isAdmin({}, ADMIN)).toBe(false);
  });

  it("raises sources and passages for an admin's notebook and never lowers them", () => {
    const env = { ADMIN_SUBJECTS: ADMIN } as unknown as Env;
    expect(limitsFor(env, OTHER)).toMatchObject({ sources: 50, passages: 8000 });
    expect(limitsFor(env, ADMIN)).toMatchObject({ sources: ADMIN_LIMITS.sources, passages: ADMIN_LIMITS.passages, notebooks: 25 });
    expect(limitsFor({ ...env, MAX_SOURCES: "200" } as Env, ADMIN).sources).toBe(200);
  });
});
