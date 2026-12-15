import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCrisisResponse, resolveCrisisRegion, type CrisisRegion } from "./response";

const CATEGORIES = ["ACUTE_DANGER", "METHOD_SEEKING", "SUICIDAL_IDEATION", "DOMESTIC_VIOLENCE", "ABUSE_DISCLOSURE", "SELF_HARM"] as const;
const REGIONS: CrisisRegion[] = ["US", "CA"];

test("resolveCrisisRegion: CA in any case maps to CA", () => {
  for (const v of ["CA", "ca", " Ca ", ["CA"]]) assert.equal(resolveCrisisRegion(v), "CA");
});

test("resolveCrisisRegion: missing, invalid or unsupported values fall back to US", () => {
  for (const v of [undefined, null, "", "US", "GB", "CAN", "C", 42, {}]) assert.equal(resolveCrisisRegion(v), "US");
});

test("default argument is US (unchanged behavior)", () => {
  for (const c of CATEGORIES) assert.deepEqual(buildCrisisResponse(c), buildCrisisResponse(c, "US"));
});

test("every category in every region has a primary and secondary with contact and number", () => {
  for (const r of REGIONS) for (const c of CATEGORIES) {
    const { resources } = buildCrisisResponse(c, r);
    for (const res of [resources.primary, resources.secondary]) {
      assert.ok(res, `${r}/${c} missing resource`);
      assert.ok(res!.name && res!.number && res!.contact, `${r}/${c} incomplete resource`);
    }
  }
});

test("text-line contacts use the 'Text X to N' form the app turns into an SMS link", () => {
  for (const r of REGIONS) for (const c of CATEGORIES) {
    const { resources } = buildCrisisResponse(c, r);
    for (const res of [resources.primary, resources.secondary]) {
      if (/^text/i.test(res!.contact)) assert.match(res!.contact, /^Text [A-Z]+ to \d+$/);
    }
  }
});

test("CA: suicidal, self-harm, method seeking and acute danger route to 988 + adult crisis text line", () => {
  for (const c of ["SUICIDAL_IDEATION", "SELF_HARM", "METHOD_SEEKING", "ACUTE_DANGER"] as const) {
    const { resources } = buildCrisisResponse(c, "CA");
    assert.equal(resources.primary.name, "9-8-8: Suicide Crisis Helpline");
    assert.equal(resources.primary.contact, "988");
    assert.equal(resources.secondary!.contact, "Text CONNECT to 741741");
  }
});

test("CA: abuse disclosure routes to Kids Help Phone + 911, never US-only lines", () => {
  const { resources } = buildCrisisResponse("ABUSE_DISCLOSURE", "CA");
  assert.equal(resources.primary.contact, "1-800-668-6868");
  assert.equal(resources.secondary!.contact, "911");
});

test("CA: domestic violence routes to 211 + 911", () => {
  const { resources } = buildCrisisResponse("DOMESTIC_VIOLENCE", "CA");
  assert.equal(resources.primary.contact, "211");
  assert.equal(resources.secondary!.contact, "911");
});

test("CA never shows a US-only number", () => {
  // 741741 is valid in Canada too (adult line), but the US keyword HOME is not used there.
  const usOnly = ["Text HOME to 741741", "1-800-422-4453", "1-800-656-4673", "1-800-799-7233", "88788"];
  for (const c of CATEGORIES) {
    const json = JSON.stringify(buildCrisisResponse(c, "CA").resources);
    for (const n of usOnly) assert.ok(!json.includes(n), `CA/${c} contains US-only ${n}`);
  }
});

test("US routing is unchanged", () => {
  assert.equal(buildCrisisResponse("SUICIDAL_IDEATION", "US").resources.secondary!.contact, "Text HOME to 741741");
  assert.equal(buildCrisisResponse("ABUSE_DISCLOSURE", "US").resources.primary.contact, "1-800-422-4453");
  assert.equal(buildCrisisResponse("DOMESTIC_VIOLENCE", "US").resources.primary.contact, "1-800-799-7233");
});
