# Synthetic demo media

`water-channel-demo.ogg`, its waveform, and its spectrogram are generated locally from synthetic
pink noise and sine tones. They contain no field recording, voice, location, or personal data.

The files exist only to exercise real browser media loading and visualization in the Milestone 1
prototype. They are dedicated to the public domain under CC0-1.0. The interface's archival
metadata is representative seed data, not a claim about the synthetic signal.

`ANTIOQUIA_001_BWF.wav` is a six-second, 48 kHz, stereo, 24-bit PCM Broadcast Wave fixture for
the Milestone 2 native ingestion path. Its synthetic `bext` fields contain a description,
originator, originator reference, and local origination date/time. No time zone is embedded, so
tests require Cesta to retain the local value as unconfirmed and not invent a UTC instant.

Regeneration parameters and SHA-256 checksums are recorded in `manifest-sha256.txt`.

The audio is 82.431 seconds at 48 kHz, encoded as 64 kbit/s Opus. It mixes synthetic pink noise
with 118 Hz and 873 Hz sine signals, shaped by a slow synthetic amplitude envelope and bounded by
short fades. FFmpeg's `showwavespic` and `showspectrumpic` filters create the committed
visualizations from that exact file. The waveform render applies display-only gain so its shape
remains legible at table scale; this does not alter the committed audio.
