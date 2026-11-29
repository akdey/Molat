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

    to_append, to_update, to_delete, id_map = compute_table_diff(
        user_id, "book", "book_id", db_books, sheet_books, enable_book_fallback=True
    )

    assert len(to_update) == 1
    assert to_update[0][0] == "BOOK-001"
    assert to_update[0][1]["title"] == "Updated Title"
    assert len(to_append) == 1
    assert to_append[0]["book_id"] == "new-uuid-book-3"
    assert to_delete == ["BOOK-002"]
    assert id_map[uuid_book_1] == "BOOK-001"
