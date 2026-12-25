import { describe, expect, it } from "vitest";
import { homeFor, homeForView, isStaff, navFor, roleLabel, viewModeFor } from "../lib/nav";

const hrefs = (role: Parameters<typeof navFor>[0]) => navFor(role).flatMap((g) => g.items.map((i) => i.href));

describe("menu drawer links", () => {
  it("members only see their own training pages", () => {
    expect(hrefs("member")).toEqual(["/app", "/app?view=program", "/app?view=history", "/app?view=profile"]);
    expect(hrefs(null)).toEqual(hrefs("member"));
  });

  it("coaches get the coach tools but not TV pairing", () => {
    const h = hrefs("coach");
    expect(h).toContain("/builder");
    expect(h).toContain("/remote");
    expect(h).toContain("/coach#members");
    expect(h).not.toContain("/coach#pair-tv");
    expect(h.filter((x) => x.startsWith("/app"))).toEqual([]);
  });

  it("admins also pair TVs", () => {
    expect(hrefs("admin")).toContain("/coach#pair-tv");
    expect(navFor("admin").map((g) => g.title)).toEqual(["Coach", "Gym admin"]);
  });

  it("lets staff switch to the member view and back", () => {
    expect(viewModeFor("/app")).toBe("member");
    expect(viewModeFor("/app?view=program")).toBe("member");
    expect(viewModeFor("/coach")).toBe("coach");
    expect(viewModeFor("/programs")).toBe("coach");
    expect(viewModeFor("/apple")).toBe("coach");
    expect(navFor("admin", "member")).toEqual(navFor("member"));
    expect(navFor("coach", "member")).toEqual(navFor("member"));
    expect(navFor("member", "coach")).toEqual(navFor("member"));
    expect(homeForView("member")).toBe("/app");
    expect(homeForView("coach")).toBe("/coach");
  });

  it("sends each role to its dashboard", () => {
    expect(homeFor("admin")).toBe("/coach");
    expect(homeFor("coach")).toBe("/coach");
    expect(homeFor("member")).toBe("/app");
    expect(homeFor(null)).toBe("/app");
    expect(isStaff("display")).toBe(false);
    expect(roleLabel("admin")).toBe("Admin");
  });
});
