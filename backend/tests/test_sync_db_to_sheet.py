from scripts.sync_db_to_sheet import (
    compute_table_diff,
    sanitize_cell,
    to_uuid,
)


def test_sanitize_cell_formula_injection_and_isbn():
    assert sanitize_cell("title", "=SUM(A1:A5)") == "'=SUM(A1:A5)"
    assert sanitize_cell("notes", "+cmd|'/c calc'!A0") == "'+cmd|'/c calc'!A0"
    assert sanitize_cell("notes", "@malicious") == "'@malicious"
    assert sanitize_cell("isbn_13", "0143426583") == "'0143426583"
    assert sanitize_cell("isbn_10", "'0143426583") == "'0143426583"
    assert sanitize_cell("title", "Normal Book") == "Normal Book"


def test_compute_table_diff_matches_sheet_ids_via_uuidv5_and_isbn():
    user_id = "usr_test_123"
    uuid_book_1 = to_uuid(user_id, "book", "BOOK-001")

    sheet_books = [
        {"book_id": "BOOK-001", "title": "Old Title", "isbn_13": "'9780552125697", "authors": "F. Forsyth"},
        {"book_id": "BOOK-002", "title": "Removed Book", "isbn_13": "'9780000000002", "authors": "Someone"},
    ]
    db_books = [
        {"book_id": uuid_book_1, "title": "Updated Title", "isbn_13": "'9780552125697", "authors": "F. Forsyth"},
        {"book_id": "new-uuid-book-3", "title": "Brand New Book", "isbn_13": "'9780143426585", "authors": "Author"},
    ]

    to_append, to_update, to_delete, id_map, alias_map = compute_table_diff(
        user_id, "book", "BOOK", "book_id", db_books, sheet_books, fallback_mode="book"
    )

    assert len(to_update) == 1
    assert to_update[0][0] == "BOOK-001"
    assert to_update[0][1]["title"] == "Updated Title"
    assert len(to_append) == 1
    assert to_append[0]["book_id"] == "BOOK-003"
    assert to_delete == ["BOOK-002"]
    assert id_map[uuid_book_1] == "BOOK-001"
    assert id_map["new-uuid-book-3"] == "BOOK-003"
    assert alias_map["new-uuid-book-3"] == "BOOK-003"


def test_compute_table_diff_dedupes_reading_logs_and_replaces_raw_uuids():
    user_id = "usr_test_123"
    book_alias_map = {"raw-book-uuid": "BOOK-001", "BOOK-001": "BOOK-001"}

    sheet_logs = [
        {"log_id": "LOG-001", "book_id": "raw-book-uuid", "session_date": "2026-12-10", "start_page": 1, "end_page": 20, "duration_minutes": 30},
        {"log_id": "LOG-002", "book_id": "BOOK-001", "session_date": "2026-12-10", "start_page": 1, "end_page": 20, "duration_minutes": 30},
        {"log_id": "raw-log-uuid-2", "book_id": "BOOK-001", "session_date": "2026-12-11", "start_page": 21, "end_page": 40, "duration_minutes": 25},
    ]
    db_logs = [
        {"log_id": "db-log-uuid-1", "book_id": "BOOK-001", "session_date": "2026-12-10", "start_page": 1, "end_page": 20, "duration_minutes": 30},
        {"log_id": "raw-log-uuid-2", "book_id": "BOOK-001", "session_date": "2026-12-11", "start_page": 21, "end_page": 40, "duration_minutes": 25},
    ]

    to_append, to_update, to_delete, _, _ = compute_table_diff(
        user_id,
        "reading_log",
        "LOG",
        "log_id",
        db_logs,
        sheet_logs,
        fallback_mode="reading_log",
        book_alias_map=book_alias_map,
    )

    assert len(to_append) == 1
    assert to_append[0]["log_id"] == "LOG-003"
    assert "LOG-002" in to_delete
    assert "raw-log-uuid-2" in to_delete
