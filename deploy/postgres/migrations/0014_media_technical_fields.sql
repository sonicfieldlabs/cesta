-- Keep content hashes, ownership, storage keys and source links immutable.
grant update (duration_ms, sample_rate_hz, channels) on cesta.audio_assets to cesta_worker;
grant update (embedded_metadata, raw_extraction) on cesta.asset_objects to cesta_worker;
create policy asset_objects_worker_metadata on cesta.asset_objects
for update to cesta_worker using (true) with check (true);
