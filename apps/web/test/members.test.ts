import { afterEach, describe, expect, it } from "vitest";
import { parseCsv, rosterFromCsv, statusIsActive, toCsv } from "../lib/members";
import { POST } from "../app/api/gymdesk/sync/route";

describe("reading a GymDesk member export", () => {
  it("parses quoted fields, doubled quotes, CRLF and a byte-order mark", () => {
    expect(parseCsv('\uFEFFa,b\r\n"x, y","say ""hi"""\r\n\r\n')).toEqual([
      ["a", "b"],
      ["x, y", 'say "hi"'],
    ]);
  });

  it("finds the columns and decides who is active", () => {
    const csv = [
      "Member ID,First Name,Last Name,Email Address,Membership Plan,Billing Status",
      "101,Ana,Silva,ANA@Example.com,Remote Unlimited,Active",
      "102,Ben,Ng,ben@example.com,Remote Unlimited,Past Due",
      "103,Cal,,cal@example.com,Class Pack,Cancelled",
      "104,No,Email,,Remote,Active",
    ].join("\n");
    const r = rosterFromCsv(csv);
    expect(r.skipped).toBe(1);
    expect(r.columns).toMatchObject({ id: "Member ID", email: "Email Address", name: "First Name + Last Name", status: "Billing Status" });
    expect(r.members).toEqual([
      { id: "101", email: "ana@example.com", name: "Ana Silva", plan: "Remote Unlimited", active: true },
      { id: "102", email: "ben@example.com", name: "Ben Ng", plan: "Remote Unlimited", active: false },
      { id: "103", email: "cal@example.com", name: "Cal", plan: "Class Pack", active: false },
    ]);
  });

  it("treats everyone as active without a status column, using the email as id", () => {
    const r = rosterFromCsv("Name,Email\nDee,dee@example.com\n");
    expect(r.members).toEqual([{ id: "dee@example.com", email: "dee@example.com", name: "Dee", plan: undefined, active: true }]);
  });

  it("refuses a file with no email column", () => {
    expect(() => rosterFromCsv("Name,Phone\nDee,555\n")).toThrow(/email column/);
  });

  it("reads GymDesk-style status words", () => {
    for (const s of ["Active", "active", "Current", "Paid", "Active - Recurring"]) expect(statusIsActive(s)).toBe(true);
    for (const s of ["Inactive", "Cancelled", "Canceled", "Frozen", "Past due", "Expired", "Suspended", "", "Lead"])
      expect(statusIsActive(s)).toBe(false);
  });

  it("writes CSV safely for spreadsheets", () => {
    expect(toCsv([["a,b", 'q"t', "=SUM(A1)", null, 3]])).toBe('"a,b","q""t","\'=SUM(A1)",,3');
  });
});

describe("the GymDesk sync endpoint", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });
  const call = (body: unknown, auth?: string) =>
    POST(
      new Request("http://localhost/api/gymdesk/sync", {
        method: "POST",
        headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) },
        body: JSON.stringify(body),
      }),
    );

  it("refuses requests without the shared secret, or when none is set", async () => {
    process.env.GYMDESK_SYNC_SECRET = "a-long-enough-test-secret-value";
    expect((await call({ members: [] })).status).toBe(401);
    expect((await call({ members: [] }, "Bearer wrong")).status).toBe(401);
    process.env.GYMDESK_SYNC_SECRET = "short";
    expect((await call({ members: [] }, "Bearer short")).status).toBe(401);
  });

  it("refuses an empty full list, so a bad export can't lock everyone out", async () => {
    process.env.GYMDESK_SYNC_SECRET = "a-long-enough-test-secret-value";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:1";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "unused";
    const r = await call({ members: [{ email: "not-an-email" }] }, "Bearer a-long-enough-test-secret-value");
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/empty list/);
  });
});
