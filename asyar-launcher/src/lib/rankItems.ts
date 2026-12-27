/**
 * Field accessors that project an arbitrary item onto the shape the
 * tiered fuzzy ranker understands. `title` is the primary match target;
 * `subtitle` and `keywords` are secondary. Only `id` and `title` are required.
 */
export interface RankableFields<T> {
  id: (item: T) => string;
  title: (item: T) => string;
  subtitle?: (item: T) => string | undefined;
  keywords?: (item: T) => string[];
}

export enum MatchTier {
  ExactTitle = 1,
  TitlePrefix = 2,
  TitleFuzzy = 3,
  SubtitleOrKeyword = 4,
}

const COMBINING_MARKS = /[\u0300-\u036f]/g;
const HAS_COMBINING_MARK = /[\u0300-\u036f]/;
const LATIN_CHAR = /\p{Script=Latin}/u;

/**
 * Match nucleo-matcher's `Normalization::Smart` per code point:
 * lowercase every character, and strip combining diacritics only from Latin
 * letters so scripts like Cyrillic (`й` ≠ `и`) and Hangul stay intact.
 */
function foldChar(ch: string, stripLatinAccents: boolean): string {
  if (ch.charCodeAt(0) < 128) return ch.toLowerCase();
  const lower = ch.toLowerCase();
  if (lower === 'ς') return 'σ';
  if (!stripLatinAccents || !LATIN_CHAR.test(lower)) return lower;
  return lower.normalize('NFD').replace(COMBINING_MARKS, '');
}

/**
 * Fast, allocation-efficient subsequence fuzzy match.
 * Returns a numerical score if `query` is a subsequence of `target`, or null if not.
 * Higher scores indicate better matches.
 */
export function fuzzyMatchScore(target: string, query: string): number | null {
  if (query.length === 0) return 0;

  const targetChars = Array.from(target);
  const queryChars = Array.from(query);
  const tLen = targetChars.length;
  const qLen = queryChars.length;
  if (qLen > tLen) return null;

  const stripLatinAccents = !queryChars.some(
    (ch) => LATIN_CHAR.test(ch) && HAS_COMBINING_MARK.test(ch.normalize('NFD')),
  );
  const tFolded = targetChars.map((ch) => foldChar(ch, stripLatinAccents));
  const qFolded = queryChars.map((ch) => foldChar(ch, stripLatinAccents));

  let qIdx = 0;
  let score = 0;
  let consecutive = 0;
  let prevMatchIdx = -1;

  for (let tIdx = 0; tIdx < tLen; tIdx++) {
    if (tFolded[tIdx] === qFolded[qIdx]) {
      let matchScore = 10;

      // Bonus for consecutive matching characters
      if (prevMatchIdx === tIdx - 1) {
        consecutive++;
        matchScore += consecutive * 6;
      } else {
        consecutive = 0;
      }

      // Bonus for word boundaries (start of string, whitespace, hyphen, underscore, slash, dot)
      if (tIdx === 0) {
        matchScore += 18;
      } else {
        const prevChar = targetChars[tIdx - 1];
        const currChar = targetChars[tIdx];
        if (
          prevChar === ' ' ||
          prevChar === '_' ||
          prevChar === '-' ||
          prevChar === '/' ||
          prevChar === '.'
        ) {
          matchScore += 14;
        } else if (currChar !== currChar.toLowerCase() && prevChar === prevChar.toLowerCase()) {
          // CamelCase boundary bonus
          matchScore += 10;
        }
      }

      // Proximity to start bonus
      matchScore += Math.max(0, 8 - tIdx);

      score += matchScore;
      prevMatchIdx = tIdx;
      qIdx++;

      if (qIdx === qLen) {
        // Full query matched. Slight penalty for unmatched trailing length.
        score -= tLen - qLen;
        return score;
      }
    }
  }

  return null;
}

interface ClassifiedMatch<T> {
  item: T;
  id: string;
  tier: MatchTier;
  fuzzyScore: number;
  nameLower: string;
}

/**
 * Rank a list against a query using the Zero-IPC Fast Path in-memory tiered ranker.
 *
 * Implements the Data-Affinity Principle:
 * For data already resident in frontend memory (snippets, walkthrough, settings, store),
 * filtering and ranking execute directly in JavaScript with zero serialization and
 * zero IPC overhead across the Tauri bridge.
 *
 * - Empty or whitespace-only query: returns the list unchanged immediately.
 * - Non-empty query: classifies into tiers (ExactTitle → TitlePrefix → TitleFuzzy → SubtitleOrKeyword),
 *   sorts by best match first, and drops non-matches.
 */
export async function rankItems<T>(
  query: string,
  items: T[],
  fields: RankableFields<T>,
): Promise<T[]> {
  const trimmed = query.trim();
  if (!trimmed || items.length === 0) return items;

  return classifyRankItems(trimmed, items, fields).map((match) => match.item);
}

/** Classify and sort non-empty queries; numeric scores remain engine-specific. */
export function classifyRankItems<T>(
  query: string,
  items: T[],
  fields: RankableFields<T>,
): ClassifiedMatch<T>[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const qLower = trimmed.toLowerCase();
  const matches: ClassifiedMatch<T>[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const id = fields.id(item);
    const title = fields.title(item);
    const titleLower = title.toLowerCase();

    // Tier 1: Exact Title Match
    if (titleLower === qLower) {
      matches.push({
        item,
        id,
        tier: MatchTier.ExactTitle,
        fuzzyScore: 1000,
        nameLower: titleLower,
      });
      continue;
    }

    // Tier 2: Title Prefix Match
    if (titleLower.startsWith(qLower)) {
      matches.push({
        item,
        id,
        tier: MatchTier.TitlePrefix,
        fuzzyScore: 500 + Math.max(0, 100 - titleLower.length),
        nameLower: titleLower,
      });
      continue;
    }

    // Tier 3: Title Fuzzy Match
    const titleFuzzy = fuzzyMatchScore(title, trimmed);
    if (titleFuzzy !== null) {
      matches.push({
        item,
        id,
        tier: MatchTier.TitleFuzzy,
        fuzzyScore: titleFuzzy,
        nameLower: titleLower,
      });
      continue;
    }

    // Tier 4: Subtitle or Keyword Match
    const subtitle = fields.subtitle?.(item);
    const keywords = fields.keywords?.(item) ?? [];
    // Shared fixture enforces Rust/TS membership and tiers, not numeric scores.
    const haystack = [subtitle, ...keywords].filter(Boolean).join(' ');
    const bestSecondaryScore = fuzzyMatchScore(haystack, trimmed);

    if (bestSecondaryScore !== null) {
      matches.push({
        item,
        id,
        tier: MatchTier.SubtitleOrKeyword,
        fuzzyScore: bestSecondaryScore,
        nameLower: titleLower,
      });
      continue;
    }

    // Non-matches are dropped
  }

  // Sort best matches first:
  // 1. Tier ascending (lower tier number is higher priority)
  // 2. Fuzzy score descending (higher score is better)
  // 3. Lowercase name alphabetical
  matches.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (b.fuzzyScore !== a.fuzzyScore) return b.fuzzyScore - a.fuzzyScore;
    return a.nameLower.localeCompare(b.nameLower);
  });

  return matches;
}
