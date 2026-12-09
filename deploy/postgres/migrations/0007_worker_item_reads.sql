-- Worker Item updates select and lock the base row. PostgreSQL RLS requires
-- a SELECT policy as well as the existing UPDATE policy for that operation.
create policy items_worker_select on cesta.items
for select to cesta_worker using (true);

-- Upload validation changes only the ingest status of a verified Asset.
grant update (ingest_status) on cesta.audio_assets to cesta_worker;
create policy audio_assets_worker_update on cesta.audio_assets
for update to cesta_worker using (true) with check (true);
