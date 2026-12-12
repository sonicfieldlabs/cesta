# Qualifying BirdNET analysis

The optional BirdNET 2.4 runner uses TensorFlow.js locally with weights downloaded or imported
by the user and verified file by file (`packages/ui/src/features/bioacoustics/birdnetManifest.ts`). The
weights are CC BY-NC-SA 4.0 and are never committed or bundled.

The Analyze actions stay hidden (`BIRDNET_ANALYSIS_AVAILABLE = false`) until an analysis has run
end to end in each runtime below and the evidence is recorded.

Use authorized model files and reference recordings with explicit machine-processing permission.
Keep qualification separate from user Libraries. Declare the expected species, comparison tolerance
and backend before the run. Verify denial without permission, cancellation, offline restart,
machine attribution and local removal. Never infer authorization from a model download.

## 1. Node, CPU backend (the model and the analysis code)

1. Download the pinned files listed in the manifest into a directory, keeping their relative paths
   (`model.json`, `group1-shard*.bin`, `area-model/…`, `labels/en_us.txt`, `labels/es.txt`).
2. Convert a recording whose species you know to 48 kHz mono float32:
   `ffmpeg -i take.wav -t 30 -ac 1 -ar 48000 -f f32le take.f32`
3. Run the evidence test (it checks every model file's SHA-256 against the manifest):

   ```sh
   CESTA_BIRDNET_MODEL_DIR=/path/to/model \
   CESTA_BIRDNET_PCM_F32=/path/to/take.f32 \
   CESTA_BIRDNET_EXPECT="Turdus merula" \
   pnpm --filter @cesta/ui exec vitest run test/birdnet-model.evidence.test.ts --silent=false
   ```

   It prints the species found, their best scores and the area-model score, and fails if the
   expected species is missing. Without the variables the test is skipped.

## 2. Browser (WebGL)

1. In Settings → BirdNET, download the model (or import the folder from step 1).
2. In the browser console, on the Cesta origin: `localStorage.setItem('cesta:birdnet-qualification', 'on')`,
   then reload. This shows the Analyze actions on this device only.
3. Open an Item whose rights allow machine processing and whose audio has a known species; run
   Analyze. Record the browser and version, the backend (the account's provenance lists it under
   `parameters.runtime`, `tfjs-webgl` or `tfjs-cpu`), the species found and the time taken.
4. Remove the key afterwards: `localStorage.removeItem('cesta:birdnet-qualification')`.

## 3. Desktop webview

Repeat step 2 in the desktop app (the developer tools of a debug build give the console). The
WebKit webview must provide the Cache API and WebGL; record what it reports.

## After qualification

Keep `BIRDNET_ANALYSIS_AVAILABLE` false until both runtime results have been reviewed. Any
activation requires a separate decision with recorded evidence and matching updates to Settings,
the capability table, README and CHANGELOG.
