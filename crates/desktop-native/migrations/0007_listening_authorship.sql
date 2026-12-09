ALTER TABLE listening_records
ADD COLUMN authorship TEXT
CHECK (authorship IS NULL OR authorship IN ('human', 'machine'));

ALTER TABLE listening_records
ADD COLUMN revises_record_id TEXT
REFERENCES listening_records(id)
DEFERRABLE INITIALLY DEFERRED;

CREATE UNIQUE INDEX listening_records_revises_record_idx
ON listening_records (revises_record_id)
WHERE revises_record_id IS NOT NULL;
