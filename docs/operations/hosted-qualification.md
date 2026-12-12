# Hosted and optional integration checks

Record the Git revision, any local patch digest, OS, database and tool versions, migrations,
test counts, expected skips and exceptions for each release candidate. A local run covers
only the tested binaries and network configuration. Use synthetic media and a fresh, private
test environment. Keep tokens, workshop codes, actual coordinates and raw request logs out of
the report.

## Service checks

- Poll `GET /api/v1/health` for API liveness. Use `GET /api/v1/ready` before sending traffic.
  Readiness returns 200 or 503 with a short status. It compares the full database migration
  list and digests, then verifies object write, read and removal. Compose sets
  `CESTA_REQUIRE_WORKER=true` to require a worker progress marker within 90 seconds.
  Check the queue separately. A responsive worker can still have failing jobs.
- Collect aggregate metrics privately with
  `docker compose exec -T db psql -X -U cesta_owner -d "cesta${CESTA_GENERATION:-}" < deploy/scripts/metrics.sql`.
  Set the shell's generation to match the deployment. With direct PostgreSQL access, use
  `psql -X -f deploy/scripts/metrics.sql` against the active database.
  A null oldest age means no queued job. A null backup age means there is no recorded
  successful backup in that database. Alert on sustained queue growth, rising retries or
  checksum failures, exhausted jobs, loss of readiness and backups older than the recovery
  objective. Configure the collector and notification channel separately.
- Rehearse missing storage, a stopped database, a stale worker and migration drift in isolation.
  Confirm readiness recovers after each repair. Interrupt an active render and start two
  workers after lease expiry. Verify one derivative per request even after replay. Exercise
  both rejected and authorized job retry and confirm the exhausted count clears.
- Follow the [backup and restore runbook](backup-restore.md) during test uploads.
  Compare original and derivative hashes on the restored pair and after switching back.
  Reject mismatched pairs and test extraction failure before loading the database.

## Repeatable HTTP checks

The optional [hosted workflow](../../.github/workflows/hosted-smoke.yml) runs on explicit
dispatch. It uses a disposable stack, restarts the services, exercises publication, then
switches to restored data and back. For a local equivalent, first run `pnpm check` with
`CESTA_REQUIRE_POSTGRES_TESTS=1` and `CESTA_TEST_POSTGRES_URL` pointing at a disposable test
database. Separately start the API and worker with an empty object root and a new single-project
database. Also test migration from the previous schema with an existing fixture, then run the
migrations again. Check the retained Project, migration digests and role boundaries.

Use a loopback URL without a path and the same synthetic bootstrap invitation as the API.
The following test joins the Project, creates accounts, writes files, **publishes and withdraws**
an Item and changes Project settings. Run only on the disposable stack. Keep the temporary
state file private. It contains an active session.

```sh
umask 077
state_dir=$(mktemp -d)
export CESTA_SMOKE_STATE_FILE="$state_dir/session.json"
export CESTA_SMOKE_BASE_URL=http://localhost:18080
export CESTA_DISPOSABLE_SMOKE=1
node deploy/scripts/hosted-smoke.mjs
# Restart the disposable services, wait for readiness, then reuse the same state.
node deploy/scripts/hosted-smoke.mjs
node deploy/scripts/hosted-matrix.mjs
# Repeat hosted-smoke.mjs after restore and again after rollback.
rm -f "$CESTA_SMOKE_STATE_FILE"
rmdir "$state_dir"
```

Compare observed methods, route templates and status codes with the OpenAPI document.
Check role denials and stale revisions, session renewal and revocation, workshop codes,
idempotent Pool retries, media ranges, attachments, review, exports and withdrawal.
Route coverage alone cannot establish every combination of role and payload.
Test both [connection profiles](../lan-workshop-hosting.md) including public embed isolation,
a separate Pool, denied origins, disconnected search and unavailable tiles. Check phone and
desktop behavior on real devices before claiming workshop support.

## Optional integration boundaries

| Interface                                        | Direction and supported data                                                                                                                           | Restrictions and conversion losses                                                                                                                                                                                                                                                                           |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Akousma 1.6.0 with `cesta/listening-record/v1.0` | Import and export listening records with attribution, body, epistemic status, source and revision references.                                          | The raw import stays private and is excluded from re-export. Missing or mismatched media can leave an Item-level record. Human revisions must follow the current head. Local paths are omitted. Exact location needs explicit selection. Public location output omits private labels, accuracy and altitude. |
| Research MCP prototype `2026-07-28`              | A host can grant Item read, search, listening record creation, annotation, vocabulary listing and record export independently.                         | No default production grants. Validate arguments and IDs before dispatch. Preserve attribution and apply the host's Project and field permissions. Hosts must honor cancellation and the 30-second deadline, including before committing a write.                                                            |
| Plugin registry `cesta.plugin/v0.1`              | Import manifest metadata, declared permissions and execution type for validation.                                                                      | Disabled by default. A valid entry grants no access and runs no plugin code.                                                                                                                                                                                                                                 |
| BirdNET 2.4                                      | Opt-in management of pinned weights and labels. Display the model license, verify file hashes and exercise cancellation, cache validation and removal. | Normal analysis stays disabled. Require authorized recordings, explicit per-take permission and qualification mode. Compare browser and packaged WebView results against a reference with a declared tolerance, including offline restart. Keep machine observations separate from human records.            |

For desktop releases, use a disposable copy of a closed Library. Exercise package import,
reopen and media generation with and without MediaInfo. Check late and manual update results,
failed verification, retry and explicit restart consent. A signed staged install, recovery from
backup and rollback on each supported OS remain separate release checks.
