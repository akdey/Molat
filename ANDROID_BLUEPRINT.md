# Molat (মলাট) — Native Android Rewrite Blueprint

> **Handoff Instruction for New Workspace:**
> Read this document in full before scaffolding or writing code. This is the single source of truth for rewriting **Molat** as a **100% local-first, offline-first, no-database native Android app** in **Kotlin + Jetpack Compose**.

---

## 1. Product Vision & Scope

**Molat** is a private, editorial-grade personal library catalog, reading habit tracker, and focus companion.

### What We Keep
1. **Bookshelf (3 Views):**
   - **Cover Grid:** Dust jackets with subtle spine depth and detail drawer.
   - **Proportional Spine View:** Virtual wooden shelves rendering book heights (`height_mm`) and widths (`thickness_mm` or `page_count`) proportionally via Compose `Canvas` / `LazyColumn`, with location shelf tabs and `overflow-x-auto` / responsive fit.
   - **Financial Portfolio Ledger:** Total spent (`purchase_price`), retail value (`rp`), net savings, discount %, and status breakdown (including `PAUSED` / `ABANDONED`).
2. **Instant Camera ISBN Scanner:**
   - **CameraX + Google ML Kit Barcode Scanning** (EAN-13 / ISBN-13 / UPC-A).
   - **7-Tier Metadata & Cover Enrichment:** Google Books (ISBN) -> Google Books (Title+Author) -> Apple Books (`IN`, then `US` 600x600) -> Open Library (ISBN) -> Open Library (Title+Author) -> Direct Open Library cover URL, rejecting 1x1 pixels / invalid images, cached locally on disk with **Coil**.
3. **Reading Logs, Streak Engine & 365-Day Heatmap:**
   - Inclusive page counting (`pagesRead = endPage - startPage + 1`).
   - Customizable `dailyGoalPages` (default `15`).
   - **Progressive 3-Shield Freeze Bank:**
     - `0 -> 1` shield: 7 active days (or 3 days in fast recovery after bank empties).
     - `1 -> 2` shields: 5 active days.
     - `2 -> 3` shields: 7 active days.
     - Retrospective evaluation: never freeze "today" while in progress.
   - **365-Day Contribution Heatmap** + **14-day rolling velocity**.
4. **Ambient Reading Focus Room:**
   - Wall-clock epoch timer (`SystemClock.elapsedRealtime()` / `System.currentTimeMillis()`) with optional **Foreground Service** notification controls and optional **WakeLock** (`FLAG_KEEP_SCREEN_ON` / `PowerManager.WakeLock`).
   - **8 Offline Soundscapes:** Mute, Rain, Fireplace, Cafe, Ocean, Forest, Night, Brown Noise (bundled looping `.ogg` assets via **Media3 / ExoPlayer** or procedural `AudioTrack`). Pause/resume cleanly synced with timer.
5. **100% On-Device Voice Assistant (Hold-to-Talk):**
   - Android `SpeechRecognizer` + `TextToSpeech`.
   - Intents: `PICK_NEXT_READ`, `LOCATE_BOOK`, `LENDING_INFO`, `START_FOCUS`, `LOG_READING`.
6. **Personal Lending & Borrower Ledger:**
   - Track `ACTIVE` / `RETURNED` loans, overdue status, automatic `book.location = "Lent to {borrowerName}"` sync (restored on return/delete), and 1-tap **WhatsApp** reminder (`Intent` to `https://wa.me/...`).
7. **Acquisitions Wishlist:**
   - Track desired books with `expectedRp` and `targetPrice`, plus 1-click **Acquire** into the main library.
8. **Deep Library Analytics:**
   - Genre distribution, **Title Anatomy** (word frequency cloud from `book.title`), **Historical Publication Eras**, **Acquisition Waves** (YoY only for consecutive numeric years), **Reader's Clock** (only show timed pace/rhythm when real session/heatmap data exists — never fabricate fallback numbers).
9. **"Pick My Next Read" (TBR Randomizer).**
10. **Backup & Portability:**
    - 1-tap **Export / Import JSON Archive** via Android Storage Access Framework (`ACTION_CREATE_DOCUMENT` / `ACTION_OPEN_DOCUMENT`), plus optional **Google Drive AppData backup**.

### What We Drop (Zero Backend / Zero Cloud)
- FastAPI server, PostgreSQL/Supabase, JWT Auth, Mailbrix Email OTP.
- **Family Alcoves** (`alcove_id`, `user_book_states`, household invites).
- **Adda** (Public/Alcove social feeds — optionally keep personal **Commonplace Quotes / Marginalia** as a simple `List<BookNote>` inside `Book`).
- In-app Notification Bell.

### Play Store Differentiators to Build
1. **"In-Bookstore" Quick-Scan Mode:** Scan an ISBN in a shop -> instant verdict (*"Already on your Shelf (Rack 2)"*, *"In Wishlist (Budget ₹350)"*, or *"New — Add to Library"*).
2. **Camera Quote Scanner (On-Device OCR):** ML Kit Text Recognition to capture physical page quotes straight into a book's personal notes.
3. **1-Tap Goodreads / StoryGraph CSV Import.**
4. **Home Screen Widgets (Glance):** Daily streak + "Currently Reading" quick-log widget.
5. **E-Ink / High-Contrast Mode** (for Onyx Boox & Android e-readers) + **Format tag** (`PHYSICAL`, `EBOOK`, `AUDIOBOOK` with `%` progress support).

---

## 2. "No DB" Local Storage Architecture

Use **atomic JSON file persistence** in `context.filesDir` powered by **`kotlinx.serialization`**, backed by in-memory `MutableStateFlow` repositories:
- `books.json` — `List<Book>`
- `reading_logs.json` — `List<ReadingLog>`
- `loans.json` — `List<LendingRecord>`
- `wishlist.json` — `List<WishlistItem>`
- **Jetpack DataStore (Preferences)** — `dailyGoalPages`, `activeBookId`, `themeMode` (`LIGHT`, `DARK`, `EINK`), `currencySymbol` (`₹` / `$`), `proUnlocked`.

> Write pattern: always serialize to `<file>.tmp` and atomically rename to `<file>` on `Dispatchers.IO` wrapped in a `Mutex` so a crash mid-write never corrupts library data.

### Core Kotlin Data Models (`@Serializable`)

```kotlin
@Serializable
enum class ReadingStatus { UNREAD, READING, COMPLETED, PAUSED, ABANDONED }

@Serializable
enum class BookCondition { NEW, LIKE_NEW, GOOD, FAIR, POOR }

@Serializable
enum class BookFormat { PHYSICAL, EBOOK, AUDIOBOOK }

@Serializable
data class BookNote(
    val id: String,
    val quote: String,
    val page: Int? = null,
    val createdAt: String
)

@Serializable
data class Book(
    val bookId: String,
    val title: String,
    val subtitle: String? = null,
    val authors: String? = null,
    val isbn10: String? = null,
    val isbn13: String? = null,
    val publisher: String? = null,
    val publicationYear: Int? = null,
    val pageCount: Int? = null,
    val heightMm: Int? = null,
    val thicknessMm: Int? = null,
    val description: String? = null,
    val language: String = "English",
    val genres: List<String> = emptyList(),
    val coverUrl: String? = null,
    val readingStatus: ReadingStatus = ReadingStatus.UNREAD,
    val format: BookFormat = BookFormat.PHYSICAL,
    val condition: BookCondition = BookCondition.GOOD,
    val location: String = "Home Shelf",
    val purchasePrice: Double? = null,
    val rp: Double? = null,
    val purchaseDate: String? = null,
    val rating: Int? = null,
    val notes: String? = null,
    val commonplaceNotes: List<BookNote> = emptyList(),
    val createdAt: String,
    val updatedAt: String
)

@Serializable
data class ReadingLog(
    val logId: String,
    val bookId: String?,
    val bookTitleSnapshot: String? = null,
    val sessionDate: String, // YYYY-MM-DD in device local timezone
    val startPage: Int,
    val endPage: Int,
    val pagesRead: Int,
    val durationMinutes: Int = 0,
    val sessionNote: String? = null,
    val createdAt: String
)

@Serializable
enum class LendingStatus { ACTIVE, RETURNED }

@Serializable
data class LendingRecord(
    val lendingId: String,
    val bookId: String,
    val borrowerName: String,
    val borrowerContact: String? = null,
    val lentDate: String,      // YYYY-MM-DD
    val dueDate: String? = null,
    val returnedDate: String? = null,
    val status: LendingStatus = LendingStatus.ACTIVE,
    val notes: String? = null,
    val createdAt: String
)

@Serializable
data class WishlistItem(
    val wishlistId: String,
    val title: String,
    val authors: String? = null,
    val isbn13: String? = null,
    val genres: List<String> = emptyList(),
    val expectedRp: Double? = null,
    val targetPrice: Double? = null,
    val priority: String = "MEDIUM",
    val notes: String? = null,
    val createdAt: String
)
```

---

## 3. Logic Guardrails (Lessons From Molat Audit)

Ensure these rules are enforced in the Kotlin domain layer from day 1:
1. **ISBN Normalization & Duplicate Guard:** Strip hyphens/spaces; validate `/^978\d{10}$/` before deriving ISBN-10 and `/^\d{9}[\dX]$/i` before deriving ISBN-13; check for existing `(isbn13 || isbn10)` before adding a duplicate volume.
2. **Streak & Timezone Safety:** Parse `YYYY-MM-DD` using `java.time.LocalDate.parse(...)` (never UTC `Date` shifted to local time); clamp simulation start to `>= 1970-01-01`; keep `pgs > 0` for streak continuity and `dailyGoalPages` for daily goal progress.
3. **Lending Integrity:** Disallow two `ACTIVE` loans on the same `bookId`; disallow returning an already `RETURNED` record; compute `daysLent` up to `returnedDate` once returned; restore `book.location` to `"Home Shelf"` on return or deletion of an active loan.
4. **Voice Parser & Intent Priority:**
   - Match `LOCATE_BOOK` / `LENDING_INFO` / `LOG_READING` (when page keywords exist) *before* `START_FOCUS` so titles like *"Deep Focus"* don't hijack into Focus Room.
   - Use word-boundary matching (`\btitle\b`) in `fuzzyMatchBook` so `"It"` doesn't match `"written"`.
   - Strip notes, ratings, and durations before parsing page ranges.
5. **Analytics Honesty:** Never show hardcoded fallback telemetry (`38 pgs/hr`, `55% weekend`) when `readingLogs` or heatmap data is empty; show `—` / empty state.
6. **Genre Normalization:** Normalize with canonical map + singular stem (avoid stripping trailing `s` from `Politics`/`Physics`/`Business`) and deduplicate case-insensitively.

---

## 4. Editorial Design System ("Anti-Vibe")

- **Warm Paper (Light):**
  - Background: `#FBF9F5`
  - Surface / Cards: `#FFFFFF`
  - Primary Accent (Oxford Navy): `#1E3A8A`
  - Warm Highlight: `#C2410C` / `#D97706`
  - Ink Primary: `#1C1917`, Secondary: `#57534E`, Muted: `#78716C`
  - Hairline Borders: `#E7E5E4`
- **Midnight Obsidian (Dark):**
  - Background: `#0F1115`, Surface: `#171A21`, Accent: `#60A5FA`, Border: `#262A33`
- **Typography:** Editorial Serif (`Newsreader` / `Playfair Display` or `FontFamily.Serif`) for book titles & headers; clean Sans (`Inter` / `FontFamily.SansSerif`) for body; Tabular Monospace (`JetBrains Mono` / `FontFamily.Monospace`) for page numbers, timers, and ₹/\$ figures.
- **Footer:** Quiet single-line creator mark: `Molat • Engineered by AMIT KUMAR DEY`

---

## 5. Build Milestones

1. **Milestone 1 (Core Shell & Storage):** Gradle + Compose setup, Editorial Theme (Light/Dark), `JsonStorageManager` + `DataStore`, Bookshelf Cover Grid, Add/Edit Book, Book Detail Sheet.
2. **Milestone 2 (Scanner & Enrichment):** CameraX + ML Kit ISBN Scanner (including Bookstore Quick-Scan mode), 7-tier Cover/Metadata Client (Ktor) + Coil disk cache.
3. **Milestone 3 (Habits & Streaks):** Reading Log entry, `StreakCalculator` + 3-Shield Freeze Bank, 365-Day Heatmap, Home Dashboard with active book switcher.
4. **Milestone 4 (Focus Room & Voice):** Wall-clock Focus Timer + Foreground Service + 8 Offline Soundscapes (Media3), Hold-to-Talk Voice Assistant (`SpeechRecognizer` + `TextToSpeech`).
5. **Milestone 5 (Collector, Analytics & Release):** Proportional Spine View, Financial Portfolio Ledger, Lending + WhatsApp Intent, Wishlist + Acquire, Analytics Screen, ML Kit Quote OCR, Goodreads CSV Import, JSON/Drive Backup, Glance Home Widget, Play Store release prep.
