const CANONICAL_GENRE_MAP: Record<string, string> = {
  thrillers: 'Thriller',
  thriller: 'Thriller',
  suspense: 'Thriller',
  mysteries: 'Mystery',
  mystery: 'Mystery',
  detective: 'Mystery',
  biographies: 'Biography',
  biography: 'Biography',
  'biography & autobiography': 'Biography',
  autobiography: 'Autobiography',
  memoirs: 'Memoir',
  memoir: 'Memoir',
  classics: 'Classic',
  classic: 'Classic',
  essays: 'Essay',
  essay: 'Essay',
  histories: 'History',
  history: 'History',
  poems: 'Poetry',
  poetry: 'Poetry',
  'short stories': 'Short Story',
  'short story': 'Short Story',
  'comics & graphic novels': 'Graphic Novel',
  'graphic novels': 'Graphic Novel',
  'graphic novel': 'Graphic Novel',
  'science fiction': 'Sci-Fi',
  'sci fi': 'Sci-Fi',
  'sci-fi': 'Sci-Fi',
  'young adult fiction': 'Young Adult',
  'young adult': 'Young Adult',
  'juvenile fiction': 'Children',
  'literary criticism': 'Literary Criticism',
  'literary fiction': 'Literary Fiction',
  'historical fiction': 'Historical Fiction',
  'psychological fiction': 'Psychological Fiction',
  'self help': 'Self-Help',
  'self-help': 'Self-Help',
  novels: 'Novel',
  novel: 'Novel',
  romances: 'Romance',
  romance: 'Romance',
  fantasies: 'Fantasy',
  fantasy: 'Fantasy',
  horrors: 'Horror',
  horror: 'Horror',
  philosophies: 'Philosophy',
  philosophy: 'Philosophy',
  psychologies: 'Psychology',
  psychology: 'Psychology',
};

const IGNORED_GENRES = new Set(['general', 'misc', 'miscellaneous', 'uncategorized']);

function singularStem(s: string): string {
  if (!s || typeof s !== 'string') return '';
  return s
    .toLowerCase()
    .trim()
    .replace(/\s+(fiction|novels?|books?|stories|general)$/i, '')
    .replace(/(ies)$/i, 'y')
    .replace(/(?<![suic])s$/i, '')
    .trim();
}

export function normalizeGenreName(raw: string, existingGenres: string[] = []): string {
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  const lower = cleaned.toLowerCase();
  if (IGNORED_GENRES.has(lower)) return '';

  const mapped = CANONICAL_GENRE_MAP[lower] || cleaned;
  const mappedLower = mapped.toLowerCase();
  const safeExisting = existingGenres.filter((g): g is string => typeof g === 'string' && g.trim().length > 0);

  // Snap to exact existing shelf genre (case-insensitive)
  const exactExisting = safeExisting.find((g) => g.trim().toLowerCase() === mappedLower);
  if (exactExisting) return exactExisting;

  // Snap to singular/plural match in existing shelf genres
  const mappedStem = singularStem(mapped);
  const stemExisting = safeExisting.find((g) => {
    const gl = g.trim().toLowerCase();
    const gStem = singularStem(g);
    return (
      gl === mappedLower + 's' ||
      gl + 's' === mappedLower ||
      (mappedStem.length >= 4 && gStem === mappedStem)
    );
  });
  if (stemExisting) return stemExisting;

  return mapped;
}

export function parseAndNormalizeGenres(rawItems: string[], existingGenres: string[] = []): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawItems || []) {
    if (!item || typeof item !== 'string') continue;
    for (const part of item.split(/[,/]/)) {
      const norm = normalizeGenreName(part, existingGenres);
      if (!norm) continue;
      const key = norm.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(norm);
      }
    }
  }
  return out;
}

/** Find existing shelf genres that closely resemble a new/unmatched genre tag. */
export function findCloseExistingGenres(tag: string, existingGenres: string[]): string[] {
  const stem = singularStem(tag);
  const tagLower = tag.toLowerCase().trim();
  if (!tagLower) return [];
  return existingGenres.filter((g) => {
    const gLower = g.toLowerCase().trim();
    if (gLower === tagLower) return false;
    const gStem = singularStem(g);
    if (stem.length >= 4 && (gStem === stem || gStem.startsWith(stem) || stem.startsWith(gStem))) {
      return true;
    }
    if (tagLower.length >= 5 && (gLower.includes(tagLower) || tagLower.includes(gLower))) {
      return true;
    }
    if (stem.length >= 5 && gStem.length >= 5 && stem.slice(0, 5) === gStem.slice(0, 5)) {
      return true;
    }
    return false;
  });
}
