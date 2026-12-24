# MobileReelStudio

A separate Android app (Android 10 or newer): clean noise, remove pauses, remove repeats, zoom on sentences, save to the gallery. Everything runs on the phone, and the app has no internet permission.

- `web/`: the app's screens and logic. `dsp.js` is the sound analysis, `export.js` writes the MP4, `app.js` is the screen.
- `android/`: a small shell that shows those pages, opens the video picker and saves to the gallery.
- `build.sh`: builds the APK. The third-party parts are downloaded by npm with fixed versions, not stored here.

Third-party parts: DeepFilterNet3 (MIT/Apache-2.0), Mediabunny and its AAC encoder (MPL-2.0, the encoder contains FFmpeg code).
