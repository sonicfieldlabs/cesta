ALTER TABLE jobs ADD COLUMN request_json TEXT;
ALTER TABLE jobs ADD COLUMN retry_of_job_id TEXT REFERENCES jobs(id);

CREATE INDEX jobs_failed_created_idx
ON jobs (created_at DESC)
WHERE state = 'failed';

CREATE INDEX jobs_retry_of_job_id_idx
ON jobs (retry_of_job_id)
WHERE retry_of_job_id IS NOT NULL;
