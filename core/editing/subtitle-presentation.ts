export const LEGACY_SUBTITLE_PRESENTATION = Object.freeze({
  breakOnSilenceAfterMs: 500,
  maxPhraseSpanMs: 1_800,
  maxPhraseCharacters: 46,
  bottomOffsetPx: 250,
  horizontalInsetPx: 72,
  maxWidthPx: 920,
  fontSizePx: 47,
  activeTextColor: "#78F7D5",
  backgroundColor: "rgba(2, 8, 17, 0.82)",
});

export interface TimedSubtitleWord {
  cueId: string;
  rawAssetVersionId: string;
  text: string;
  timelineStartMs: number;
  timelineEndMs: number;
}

export interface SubtitlePhraseToken {
  sourceText: string;
  text: string;
  fromMs: number;
  toMs: number;
}

export interface SubtitlePhrase {
  phraseId: string;
  rawAssetVersionId: string;
  text: string;
  startMs: number;
  endMs: number;
  tokens: SubtitlePhraseToken[];
}

const endsSentence = (text: string) => /[.!?]$/.test(text.trim());
const attachesToPrevious = (text: string) => /^[,.;:!?%)}\]'’]/.test(text);

function displayToken(sourceText: string, first: boolean): string {
  const text = sourceText.trim();
  if (first || attachesToPrevious(text)) return text;
  return ` ${text}`;
}

function buildPhrase(words: TimedSubtitleWord[], index: number): SubtitlePhrase {
  const tokens = words.map((word, tokenIndex) => ({
    sourceText: word.text,
    text: displayToken(word.text, tokenIndex === 0),
    fromMs: word.timelineStartMs,
    toMs: word.timelineEndMs,
  }));
  return {
    phraseId: `${words[0]!.rawAssetVersionId}-phrase-${index + 1}`,
    rawAssetVersionId: words[0]!.rawAssetVersionId,
    text: tokens.map((token) => token.text).join(""),
    startMs: words[0]!.timelineStartMs,
    endMs: words.at(-1)!.timelineEndMs,
    tokens,
  };
}

export function groupWhisperWordsIntoPhrases(words: TimedSubtitleWord[]): SubtitlePhrase[] {
  const phrases: SubtitlePhrase[] = [];
  let current: TimedSubtitleWord[] = [];
  const closeCurrent = () => {
    if (current.length === 0) return;
    phrases.push(buildPhrase(current, phrases.length));
    current = [];
  };

  for (const word of words) {
    if (current.length === 0) {
      current.push(word);
      continue;
    }
    const first = current[0]!;
    const previous = current.at(-1)!;
    const prospective = buildPhrase([...current, word], phrases.length).text;
    const sourceChanged = word.rawAssetVersionId !== previous.rawAssetVersionId;
    const silenceMs = word.timelineStartMs - previous.timelineEndMs;
    const spanMs = word.timelineEndMs - first.timelineStartMs;
    const shouldBreak = sourceChanged
      || endsSentence(previous.text)
      || silenceMs > LEGACY_SUBTITLE_PRESENTATION.breakOnSilenceAfterMs
      || spanMs > LEGACY_SUBTITLE_PRESENTATION.maxPhraseSpanMs
      || prospective.length > LEGACY_SUBTITLE_PRESENTATION.maxPhraseCharacters;
    if (shouldBreak) closeCurrent();
    current.push(word);
  }
  closeCurrent();
  return phrases;
}

export function activeSubtitleTokenIndex(phrase: SubtitlePhrase, timeMs: number): number {
  return phrase.tokens.findIndex((token) => timeMs >= token.fromMs && timeMs < token.toMs);
}
