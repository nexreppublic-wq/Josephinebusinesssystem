import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

import { buildBrandRenderProfile } from "../../core/editing/brand-render-profile.js";
import {
  LEGACY_SUBTITLE_PRESENTATION,
  activeSubtitleTokenIndex,
  groupWhisperWordsIntoPhrases,
  type TimedSubtitleWord,
} from "../../core/editing/subtitle-presentation.js";

const assetVersionId = "11111111-1111-4111-8111-111111111111";
const word = (cueId: string, text: string, start: number, end: number): TimedSubtitleWord => ({
  cueId,
  rawAssetVersionId: assetVersionId,
  text,
  timelineStartMs: start,
  timelineEndMs: end,
});

test("legacy phrase grouping presents surrounding context instead of one-word cards", () => {
  const words = [
    word("1", "from", 0, 280),
    word("2", "beautifully", 300, 760),
    word("3", "designed", 780, 1_080),
    word("4", "living", 1_100, 1_480),
  ];
  const phrases = groupWhisperWordsIntoPhrases(words);
  assert.equal(phrases.length, 1);
  assert.equal(phrases[0]!.text, "from beautifully designed living");
  assert.equal(phrases[0]!.tokens.length, 4);
});

test("active-word highlight remains grounded in each original Whisper time range", () => {
  const words = [word("1", "But", 2_000, 2_300),word("2", "here", 2_320, 2_600),word("3", "is", 2_620, 2_760),word("4", "context", 2_780, 3_100)];
  const phrase = groupWhisperWordsIntoPhrases(words)[0]!;
  assert.equal(activeSubtitleTokenIndex(phrase, 2_450), 1);
  assert.equal(activeSubtitleTokenIndex(phrase, 2_700), 2);
  assert.deepEqual(phrase.tokens.map((token) => [token.fromMs,token.toMs]), words.map((item) => [item.timelineStartMs,item.timelineEndMs]));
});

test("phrase presentation preserves every source token without fabricating transcript text", () => {
  const words = [word("1", "I", 0, 200),word("2", "never", 220, 480),word("3", "stepped", 500, 760),word("4", "inside", 780, 1_040),word("5", "this", 1_060, 1_300)];
  const phrases = groupWhisperWordsIntoPhrases(words);
  assert.deepEqual(phrases.flatMap((phrase) => phrase.tokens.map((token) => token.sourceText)),words.map((item) => item.text));
  assert.equal(phrases[0]!.text,"I never stepped inside this");
});

test("recovered production style uses the legacy safe-zone and teal active word", () => {
  const profile = buildBrandRenderProfile({companyName:"Portable Business",creativePackageId:"22222222-2222-4222-8222-222222222222"});
  assert.equal(LEGACY_SUBTITLE_PRESENTATION.bottomOffsetPx,250);
  assert.equal(profile.subtitleStyle.bottomOffsetPx,250);
  assert.equal(profile.subtitleStyle.activeTextColor,"#78F7D5");
  assert.equal(profile.subtitleStyle.fontSizePx,47);
  assert.equal(profile.subtitleStyle.backgroundOpacity,0.82);
});

test("production Remotion entry contains karaoke token rendering and no internal review overlays", async () => {
  const entry = await readFile(resolve("integrations/editing/remotion/runtime/entry.jsx"),"utf8");
  assert.match(entry,/phrase\.tokens\.map/);
  assert.match(entry,/profile\.subtitleStyle\.activeTextColor/);
  assert.match(entry,/bottom:subtitleBottom/);
  assert.doesNotMatch(entry,/AI BRAND AMBASSADOR|FULL STORY|INTENT LOCKED|AUTO STT|STORY SEQUENCE LOCKED|LESSON 03|REAL MEDIA E2E|HUMAN REVIEW REQUIRED/i);
});
