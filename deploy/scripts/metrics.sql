-- Run privately with the operations role. No content or identifiers.
select extract(epoch from now() - min(created_at) filter (where state = 'queued')) as oldest_queued_seconds,
       sum(greatest(attempt_count - 1, 0)) as retries,
       count(*) filter (where error_code = 'job_attempts_exhausted') as exhausted,
       (select checksum_failures from cesta.operations) as checksum_failures,
       (select extract(epoch from now() - backup_at) from cesta.operations) as backup_age_seconds
from cesta.processing_jobs;
