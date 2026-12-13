import React, { useMemo, useRef, useState, useEffect } from 'react';
import { Plus, Sparkles, X, Check } from 'lucide-react';
import { findCloseExistingGenres, normalizeGenreName } from '../utils/genreNormalizer';

interface GenrePickerProps {
  value: string;
  onChange: (nextValue: string) => void;
  existingGenres: string[];
  genreCounts?: Record<string, number>;
  placeholder?: string;
}

export const GenrePicker: React.FC<GenrePickerProps> = ({
  value,
  onChange,
  existingGenres,
  genreCounts,
  placeholder = 'Select existing or type new category...',
}) => {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const existingLowerSet = useMemo(
    () => new Set(existingGenres.map((g) => g.trim().toLowerCase())),
    [existingGenres]
  );

  const selectedTags = useMemo(() => {
    return value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }, [value]);

  const selectedLowerSet = useMemo(
    () => new Set(selectedTags.map((t) => t.toLowerCase())),
    [selectedTags]
  );

  // Order NEW (unmatched) categories FIRST to draw attention
  const sortedSelectedTags = useMemo(() => {
    const newOnes = selectedTags.filter((t) => !existingLowerSet.has(t.toLowerCase()));
    const existingOnes = selectedTags.filter((t) => existingLowerSet.has(t.toLowerCase()));
    return [...newOnes, ...existingOnes];
  }, [selectedTags, existingLowerSet]);

  const newTags = useMemo(
    () => selectedTags.filter((t) => !existingLowerSet.has(t.toLowerCase())),
    [selectedTags, existingLowerSet]
  );

  // Close existing matches for any NEW tags (e.g. "Psychological Fiction" -> "Psychological")
  const suggestedReplacements = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const nt of newTags) {
      const matches = findCloseExistingGenres(nt, existingGenres).filter(
        (m) => !selectedLowerSet.has(m.toLowerCase())
      );
      if (matches.length > 0) {
        map.set(nt, matches.slice(0, 3));
      }
    }
    return map;
  }, [newTags, existingGenres, selectedLowerSet]);

  const filteredExisting = useMemo(() => {
    const q = query.trim().toLowerCase();
    return existingGenres.filter((g) => {
      if (selectedLowerSet.has(g.toLowerCase())) return false;
      if (!q) return true;
      return g.toLowerCase().includes(q);
    });
  }, [existingGenres, query, selectedLowerSet]);

  const normalizedQuery = useMemo(
    () => normalizeGenreName(query, existingGenres),
    [query, existingGenres]
  );

  const canAddQueryAsNew =
    normalizedQuery.length > 0 &&
    !existingLowerSet.has(normalizedQuery.toLowerCase()) &&
    !selectedLowerSet.has(normalizedQuery.toLowerCase());

  const commitTags = (tags: string[]) => {
    onChange(tags.join(', '));
  };

  const addTag = (rawTag: string) => {
    const norm = normalizeGenreName(rawTag, existingGenres);
    if (!norm) return;
    if (selectedLowerSet.has(norm.toLowerCase())) {
      setQuery('');
      return;
    }
    commitTags([...selectedTags, norm]);
    setQuery('');
  };

  const removeTag = (tagToRemove: string) => {
    commitTags(selectedTags.filter((t) => t.toLowerCase() !== tagToRemove.toLowerCase()));
  };

  const replaceTag = (oldTag: string, replacement: string) => {
    const filtered = selectedTags.filter((t) => t.toLowerCase() !== oldTag.toLowerCase());
    if (!filtered.some((t) => t.toLowerCase() === replacement.toLowerCase())) {
      filtered.push(replacement);
    }
    commitTags(filtered);
  };

  return (
    <div ref={containerRef} className="relative space-y-1.5">
      {/* Selected Category Chips (New categories first with warm highlight) */}
      {sortedSelectedTags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {sortedSelectedTags.map((tag) => {
            const isNew = !existingLowerSet.has(tag.toLowerCase());
            return (
              <span
                key={tag}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border transition-colors ${
                  isNew
                    ? 'bg-amber-500/15 border-amber-500/60 text-amber-800 dark:text-amber-300'
                    : 'bg-accent/10 border-accent/30 text-accent dark:text-accent-dark'
                }`}
                title={
                  isNew
                    ? 'New category (not yet in your shelf). Keep it or swap for an existing one below.'
                    : 'Existing shelf category'
                }
              >
                {isNew && (
                  <span className="inline-flex items-center gap-0.5 text-[9px] font-bold uppercase tracking-wider px-1 py-0.2 rounded bg-amber-500 text-white">
                    New
                  </span>
                )}
                <span>{tag}</span>
                <button
                  type="button"
                  onClick={() => removeTag(tag)}
                  className="hover:opacity-70 cursor-pointer"
                  aria-label={`Remove ${tag}`}
                >
                  <X size={12} />
                </button>
              </span>
            );
          })}
        </div>
      )}

      {/* Quick Swap Suggestions for New Tags */}
      {suggestedReplacements.size > 0 && (
        <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-3xs space-y-1">
          {Array.from(suggestedReplacements.entries()).map(([newTag, matches]) => (
            <div key={newTag} className="flex items-center flex-wrap gap-1.5">
              <span className="text-amber-800 dark:text-amber-300 font-medium inline-flex items-center gap-1">
                <Sparkles size={11} />
                Similar to &ldquo;{newTag}&rdquo;:
              </span>
              {matches.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => replaceTag(newTag, m)}
                  className="px-1.5 py-0.5 rounded bg-surface dark:bg-surface-dark border border-amber-500/40 text-ink dark:text-ink-dark hover:border-accent hover:text-accent font-medium cursor-pointer transition-colors"
                >
                  Use &ldquo;{m}&rdquo;
                </button>
              ))}
            </div>
          ))}
        </div>
      )}

      {/* Search / Add Input */}
      <input
        type="text"
        value={query}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            if (query.trim()) {
              addTag(query);
            }
          }
        }}
        placeholder={placeholder}
        className="w-full px-2.5 py-1.5 rounded-lg border border-rule dark:border-rule-dark bg-surface dark:bg-surface-dark text-xs focus:outline-none focus:border-accent"
      />

      {/* Dropdown List */}
      {open && (filteredExisting.length > 0 || canAddQueryAsNew) && (
        <div className="absolute z-30 left-0 right-0 mt-1 max-h-44 overflow-y-auto rounded-xl border border-rule dark:border-rule-dark bg-surface dark:bg-surface-dark shadow-lg p-1 space-y-0.5">
          {canAddQueryAsNew && (
            <button
              type="button"
              onClick={() => addTag(normalizedQuery)}
              className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-medium bg-amber-500/10 text-amber-800 dark:text-amber-300 hover:bg-amber-500/20 flex items-center justify-between cursor-pointer"
            >
              <span className="flex items-center gap-1.5">
                <Plus size={13} />
                <span>Add &ldquo;{normalizedQuery}&rdquo;</span>
              </span>
              <span className="text-[10px] uppercase tracking-wider font-bold">New</span>
            </button>
          )}
          {filteredExisting.map((g) => (
            <button
              key={g}
              type="button"
              onClick={() => addTag(g)}
              className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs text-ink dark:text-ink-dark hover:bg-accent/10 hover:text-accent flex items-center justify-between cursor-pointer transition-colors"
            >
              <span className="flex items-center gap-1.5">
                <Check size={12} className="opacity-0" />
                <span>{g}</span>
              </span>
              {genreCounts && genreCounts[g] ? (
                <span className="text-3xs text-ink-muted font-mono">{genreCounts[g]}</span>
              ) : null}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
