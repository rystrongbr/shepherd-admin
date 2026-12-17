import { test } from "node:test";
import assert from "node:assert/strict";
import { buildContent, contentSchema, PLACEHOLDER_MARKER, rawDailyVerses, type Entry } from "./content";
import { canonicalText, loadCorpus } from "../kjv/canonical";

const valid: Entry = {
  date: "2026-12-01", day: 1, subject: "The people that walked in darkness",
  preheader: "A great light", verseRef: "Isaiah 9:2",
  verseText: "The people that walked in darkness have seen a great light: they that dwell in the land of the shadow of death, upon them hath the light shined.",
  reflection: "Advent begins in the dark. God's light comes to people who are waiting.",
  question: "Where do you need light today?",
  ctaLabel: "Ask My Shepherd this question",
  ctaUrl: "https://app.myshepherdapp.church/get?src=daily_email&campaign=advent_d01",
  approved: true,
};

test("daily-verses.json is valid (fails loudly on any schema error)", () => {
  // contentSchema.parse throws with every issue listed.
  const content = buildContent(rawDailyVerses);
  assert.ok(content.entries.length >= 7);
  const dates = content.entries.map(e => e.date);
  assert.deepEqual([...dates].sort(), dates, "entries are in date order");
  content.entries.forEach((entry, index) => {
    assert.equal(entry.day, index + 1);
    assert.equal(entry.approved, false, `${entry.date}: drafts ship unapproved; Ryan approves each one`);
    if (entry.ctaUrl) {
      const url = new URL(entry.ctaUrl);
      assert.equal(url.searchParams.get("src"), "daily_email");
      assert.equal(url.searchParams.get("campaign"), `daily_${entry.date.replace(/-/g, "")}`);
    }
  });
  // Christmas week stays worship-only: no download button.
  for (const date of ["2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"]) {
    const entry = content.entry(date);
    if (entry) assert.equal(entry.ctaUrl, null, `${date} must not carry a download button`);
  }
});

test("kicker and feedbackAsk are optional, and placeholders block approval there too", () => {
  assert.doesNotThrow(() => contentSchema.parse([{ ...valid, kicker: "Today's verse", feedbackAsk: "Hit reply and tell me." }]));
  assert.doesNotThrow(() => contentSchema.parse([{ ...valid, feedbackAsk: null }]));
  assert.throws(() => contentSchema.parse([{ ...valid, feedbackAsk: `Tell me ${PLACEHOLDER_MARKER}` }]));
  assert.throws(() => contentSchema.parse([{ ...valid, kicker: `${PLACEHOLDER_MARKER}` }]));
});

test("every verse in the content file matches canonical KJV exactly (approved entries required)", () => {
  const corpus = loadCorpus();
  assert.ok(corpus, "KJV corpus must be available for this test");
  const content = buildContent(rawDailyVerses);
  for (const entry of content.entries) {
    const placeholder = entry.verseText.includes(PLACEHOLDER_MARKER) || entry.verseRef.includes(PLACEHOLDER_MARKER);
    if (placeholder) {
      assert.equal(entry.approved, false, `${entry.date}: placeholder entries must not be approved`);
      continue;
    }
    const canonical = canonicalText(entry.verseRef, corpus!);
    assert.ok(canonical, `${entry.date}: "${entry.verseRef}" is not a resolvable KJV reference`);
    assert.equal(entry.verseText, canonical, `${entry.date}: verseText must match KJV ${entry.verseRef} exactly`);
  }
  // Sanity-check the matcher itself on the sample entry.
  assert.equal(canonicalText(valid.verseRef, corpus!), valid.verseText);
});

test("schema rejects malformed entries", () => {
  const bad: unknown[] = [
    { ...valid, date: "2026-13-01" },
    { ...valid, date: "Dec 1" },
    { ...valid, approved: "true" },
    { ...valid, subject: "" },
    { ...valid, extra: 1 },
    { ...valid, ctaLabel: null },
    { ...valid, ctaUrl: "https://evil.example/get?src=daily_email&campaign=x" },
    { ...valid, ctaUrl: "https://app.myshepherdapp.church/get?src=other&campaign=advent_d01" },
    { ...valid, ctaUrl: "https://app.myshepherdapp.church/get?src=daily_email&campaign=Bad Label" },
    { ...valid, verseText: `${PLACEHOLDER_MARKER} text` },
  ];
  for (const entry of bad) assert.equal(contentSchema.safeParse([entry]).success, false, JSON.stringify(entry));
  assert.equal(contentSchema.safeParse([valid, { ...valid }]).success, false, "duplicate dates");
  assert.equal(contentSchema.safeParse([{ ...valid, ctaLabel: null, ctaUrl: null }]).success, true);
  assert.equal(contentSchema.safeParse([{ ...valid, verseText: `${PLACEHOLDER_MARKER}`, approved: false }]).success, true);
});

test("approval gate: only approved entries are returned for sending", () => {
  const content = buildContent([valid, { ...valid, date: "2026-12-02", day: 2, approved: false }]);
  assert.equal(content.approvedEntry("2026-12-01")?.day, 1);
  assert.equal(content.approvedEntry("2026-12-02"), null);
  assert.equal(content.approvedEntry("2026-12-03"), null);
  assert.equal(content.entry("2026-12-02")?.day, 2);
  assert.equal(content.nextDateAfter("2026-11-28"), "2026-12-01");
  assert.equal(content.nextDateAfter("2026-12-02"), null);
});
