# MobileReelStudio

A separate Android app (Android 10 or newer): clean noise, remove pauses, remove repeats, zoom on sentences, follow a script, show subtitles and punch words, choose the shape, save to the gallery. Everything runs on the phone, and the app has no internet permission.

- `web/`: the app's screens and logic. `picture.js` keeps the preview picture with the sound, `text.js` draws subtitles and punch words, `script.js` lines the script up with the voice, `dsp.js` is the sound analysis, `export.js` writes the MP4, `timeline.js` draws the timeline and handles touches on it, `app.js` is the screen.
- `android/`: a small shell that shows those pages, opens the video picker and saves to the gallery.
- `build.sh`: builds the APK. The third-party parts are downloaded by npm with fixed versions, not stored here.

Third-party parts: Poppins, Anton and Figtree fonts (OFL), eSpeak NG (GPL-3.0, reads the script so it can be lined up with the voice), DeepFilterNet3 (MIT/Apache-2.0), Mediabunny and its AAC encoder (MPL-2.0, the encoder contains FFmpeg code).

## Transcribing

`Speech.java` runs OpenAI's Whisper large-v3-turbo on the phone with sherpa-onnx (`build.sh` fetches the library). The 1 GB of Whisper files are not in the app: the person downloads one file in the browser, once, and picks it in the app, so the app still needs no internet permission. `web/transcript.js` turns the result into English letters, takes over the script's spelling, learns spellings from corrections, and breaks lines. `timeWords` in `web/script.js` finds when each word is said. Whisper does not know Kokni; it is heard as Hindi, and never as English, because the engine then makes up an English text. With a script, `takeOver` puts in the script's sentences where they fit the sound.

Kokni and Hindi can also be put into English. Turbo cannot translate, so this uses a second download, Whisper large-v3 (1.1 GB). Its Hindi is good; its Kokni is often wrong and needs checking.
