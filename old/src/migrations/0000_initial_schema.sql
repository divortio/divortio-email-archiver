/**
 * D1 Database Schema V1 for the Email Archiver
 */

DROP TABLE IF EXISTS email_artifacts;
DROP TABLE IF EXISTS r2_email_objects;
DROP TABLE IF EXISTS email_attachments;
DROP TABLE IF EXISTS email_archive;

CREATE TABLE email_archive
    (
        id                          TEXT
            PRIMARY KEY,
        message_id                  TEXT,
        raw_r2_key                  TEXT    NOT NULL,
        original_from               TEXT    NOT NULL,
        original_to                 TEXT,
        original_subject            TEXT,
        original_date_et            TEXT,
        original_timestamp_et       TEXT,
        original_unix_seconds       INTEGER,
        processed_date_et           TEXT    NOT NULL,
        processed_timestamp_et      TEXT    NOT NULL,
        processed_unix_seconds      INTEGER NOT NULL,
        forwarded_date_et           TEXT,
        forwarded_timestamp_et      TEXT,
        forwarded_unix_seconds      INTEGER,
        text_body                   TEXT,
        html_body                   TEXT,
        forwarder_address           TEXT    NOT NULL,
        worker_address              TEXT    NOT NULL,
        subaddress                  TEXT,
        tags_str                    TEXT,
        is_forwarded                INTEGER DEFAULT 0 NOT NULL,
        email_size_bytes            INTEGER NOT NULL,
        has_attachments             INTEGER DEFAULT 0 NOT NULL,
        attachment_count            INTEGER DEFAULT 0 NOT NULL,
        total_attachment_size_bytes INTEGER DEFAULT 0 NOT NULL,
        attachment_filenames        TEXT
    );

CREATE TABLE email_attachments
    (
        id                        TEXT
            PRIMARY KEY,
        email_id                  TEXT    NOT NULL,
        r2_key                    TEXT    NOT NULL,
        filename                  TEXT,
        content_type              TEXT,
        content_id                TEXT,
        size_bytes                INTEGER NOT NULL,
        file_extension            TEXT,
        sha256_hash               TEXT    NOT NULL,
        sent_date_et              TEXT,
        sent_timestamp_et         TEXT,
        sent_unix_seconds         INTEGER,
        FOREIGN KEY (email_id)
            REFERENCES email_archive (id)
            ON DELETE CASCADE
    );

CREATE TABLE r2_email_objects
    (
        key                            TEXT
            PRIMARY KEY,
        attachment_id                  TEXT    NOT NULL,
        email_id                       TEXT    NOT NULL,
        filename                       TEXT,
        content_type                   TEXT,
        content_id                     TEXT,
        size_bytes                     INTEGER NOT NULL,
        file_extension                 TEXT,
        sha256_hash                    TEXT    NOT NULL,
        sent_date_et                   TEXT,
        sent_timestamp_et              TEXT,
        sent_unix_seconds              INTEGER,
        version                        TEXT    NOT NULL,
        etag                           TEXT    NOT NULL,
        http_etag                      TEXT    NOT NULL,
        uploaded_date_et               TEXT,
        uploaded_timestamp_et          TEXT,
        uploaded_unix_seconds          INTEGER,
        http_metadata                  TEXT,
        custom_metadata                TEXT,
        FOREIGN KEY (email_id)
            REFERENCES email_archive (id)
            ON DELETE CASCADE,
        FOREIGN KEY (attachment_id)
            REFERENCES email_attachments (id)
            ON DELETE CASCADE
    );

CREATE TABLE email_artifacts
    (
        id                        TEXT
            PRIMARY KEY, email_id TEXT NOT NULL, type TEXT NOT NULL,          -- e.g., 'PDF'
        r2_key                    TEXT NOT NULL, created_at INTEGER NOT NULL, -- Unix timestamp (ms)
        FOREIGN KEY (email_id)
            REFERENCES email_archive (id)
            ON DELETE CASCADE
    );

CREATE INDEX IF NOT EXISTS idx_email_archive_original_from ON email_archive (original_from);
CREATE INDEX IF NOT EXISTS idx_email_archive_original_unix_seconds ON email_archive (original_unix_seconds);
CREATE INDEX IF NOT EXISTS idx_email_attachments_email_id ON email_attachments (email_id);
CREATE INDEX IF NOT EXISTS idx_email_artifacts_email_id ON email_artifacts (email_id);