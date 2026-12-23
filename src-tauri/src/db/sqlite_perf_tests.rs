use super::*;

fn status(conn: &Connection, op: i32) -> i64 {
    let (mut current, mut highest) = (0, 0);
    // SAFETY: the handle belongs to the borrowed open connection and both out pointers are valid integers
    let code = unsafe {
        rusqlite::ffi::sqlite3_db_status(conn.handle(), op, &mut current, &mut highest, 0)
    };
    assert_eq!(code, rusqlite::ffi::SQLITE_OK);
    i64::from(current)
}

#[test]
fn repeated_index_lookups_stay_in_a_bounded_page_cache() {
    use rusqlite::ffi::{SQLITE_DBSTATUS_CACHE_MISS, SQLITE_DBSTATUS_CACHE_USED};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("cache.db").display().to_string();
    SqliteAdapter::open(&path, false)
        .unwrap()
        .execute_batch(
            "CREATE TABLE big (id INTEGER PRIMARY KEY, bucket INTEGER, amount REAL, note TEXT);
             WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 199999)
             INSERT INTO big SELECT i, (i * 7919 + i / 500) % 500, i * 1.25, hex(randomblob(60)) FROM n;
             CREATE INDEX big_bucket ON big (bucket);",
        )
        .unwrap();
    let conn = SqliteAdapter::open(&path, false).unwrap();
    let misses = |sql: &str| {
        let before = status(&conn, SQLITE_DBSTATUS_CACHE_MISS);
        conn.query_row(sql, [], |row| row.get::<_, f64>(0)).unwrap();
        status(&conn, SQLITE_DBSTATUS_CACHE_MISS) - before
    };
    let lookups = "SELECT sum(amount) FROM big WHERE bucket BETWEEN 10 AND 60 AND id < 80000";
    let (first, second) = (misses(lookups), misses(lookups));
    misses("SELECT sum(length(note)) FROM big");
    let used = status(&conn, SQLITE_DBSTATUS_CACHE_USED);
    println!("sqlite page cache: misses first {first}, second {second}, used after full scan {used} bytes");
    assert!(first > 1_000, "{first}");
    assert!(second < 50, "{second}");
    assert!(used <= (PAGE_CACHE_KIB + 2_048) * 1024, "{used}");
}

#[test]
fn a_file_with_a_damaged_schema_still_opens_for_repair() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("damaged.db").display().to_string();
    let run = |sql: &str| {
        SqliteAdapter::open(&path, false)
            .unwrap()
            .execute_batch(sql)
    };
    run("CREATE TABLE a (id INTEGER); PRAGMA writable_schema=ON; UPDATE sqlite_master SET sql='CREATE TABLE a ('").unwrap();
    assert!(run("SELECT * FROM a").is_err());
    run("PRAGMA writable_schema=ON; UPDATE sqlite_master SET sql='CREATE TABLE a (id INTEGER)'")
        .unwrap();
    run("SELECT * FROM a").unwrap();
}
