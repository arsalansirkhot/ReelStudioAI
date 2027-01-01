# NewStyleEditor (first called MobileReelStudio)

A separate Android app (Android 10 or newer): clean noise, steady shaky video, make parts black and white, remove pauses, remove repeats, zoom on sentences, follow a script, show subtitles, a title and punch words, choose the shape, add an opening effect, an end card and music, save to the gallery. It can also save only the sound of a video or of an Instagram reel. All editing runs on the phone without the internet; only getting a reel from its link uses it.

- `web/`: the app's screens and logic. `picture.js` keeps the preview picture with the sound, `text.js` draws the title, subtitles and punch words, `script.js` lines the script up with the voice, `dsp.js` is the sound analysis, `export.js` writes the MP4, `timeline.js` draws the timeline and handles touches on it, `app.js` is the screen.
- `android/`: a small shell that shows those pages, opens the video picker and saves to the gallery.
- `build.sh`: builds the APK. The third-party parts are downloaded by npm with fixed versions, not stored here.

Third-party parts: Poppins, Anton and Figtree fonts (OFL), eSpeak NG (GPL-3.0, reads the script so it can be lined up with the voice), DeepFilterNet3 (MIT/Apache-2.0), Robust Video Matting (GPL-3.0, cuts the person out for the opening words), ONNX Runtime Web (MIT), handwriting fonts (OFL and Apache-2.0), Mediabunny and its AAC encoder (MPL-2.0, the encoder contains FFmpeg code).

## Transcribing

`Speech.java` runs the speech engines on the phone with sherpa-onnx (`build.sh` fetches the library). Kokni and Hindi use AI4Bharat's IndicConformer 600M (MIT), one 659 MB file for each; Kokni uses the Marathi one, the nearest language it knows. English uses OpenAI's Whisper large-v3-turbo. None of these files are in the app: the person downloads one in the browser, once, and picks it in the app, so the editor itself never goes online. `web/transcript.js` turns the result into English letters, takes the script's spelling for words that were heard (`spellFromScript`; it never adds or replaces a sentence, because people do not say their script word for word), learns spellings from corrections, and breaks lines. `timeWords` in `web/script.js` finds when each word is said. `web/words.js` spells words the person's way: from a private words file they load (never in this repository), from the corrections they make (`lessons`), and for English words from `web/english.js`.

Kokni and Hindi can also be put into English. This uses another download, Whisper large-v3 (1.1 GB). Its Hindi is good; its Kokni is often wrong and needs checking.

## Projects

Every video is a project. `web/keep.js` writes its choices down 0.2 s after each change, through the Android side into `files/projects/ID.json` (the old file is replaced only once the new one is complete), and what took long to work out into the browser's database. The start screen lists the projects; Android keeps the right to read each project's video. Work kept by versions before 2.6 becomes the first project.

## Single videos and vlogs

A vlog has several clips: some with talking, some with B-roll that lies on top of the talking or plays on its own. `web/vlog.js` holds the idea. All clips stand one after another on one hidden line of time that never changes, so pauses, repeats, transcribing and subtitles work on it just as on a single video. The order in the vlog is only the order of the kept parts (`keep`); B-roll on its own is one more part in between, and `shots` is the same list with the pictures of the B-roll on top. The preview plays one small copy of all clips joined together; saving reads the clips themselves. Each clip fills the vlog's shape until it is placed by hand.

## Moving the picture by hand

A pinch (or the mouse wheel) on the preview zooms the video, and a drag beside the texts moves it; a drag on the title, a subtitle or punch word still moves that text. `S.views` holds the result, `{z, x, y}` for the whole video (`all`) or for each clip of a vlog (its id), and `place` in `frame.js` turns it into a position for the preview and the saved video alike. The sentence zoom comes on top of it.

A clip of another shape than the vlog's is never cropped beforehand, so a pinch can bring all of it into view. Because the preview plays one joined video, every copy is then a square of 1280 with the clip whole in its middle (`SQUARE`, `mixed` and `inSquare` in `frame.js`; `V.square`), and only the clip's part of it is ever drawn.

## Audio download

`web/audio.js` is the screen: it writes the sound of a file as MP3, WAV or unchanged, into a folder that the person chose once. For a link the device side gets the file first. On the phone `Reel.java` opens the reel's public page in a hidden page of its own, `web/reelfind.js` asks Instagram from there where the video is (or finds it in the page), and `web/reelget.js` downloads it there, with the engine that has just reached Instagram; a plain download by the app is the second try. On the laptop the `Reel` class in `phone.py` runs yt-dlp, which it fetches the first time a link is used and again when Instagram has changed. The page of a sound (`/reels/audio/NUMBER/`) works too: `laptop/soundpage.py` on the laptop, `reelfind.js` on the phone. A sound that a person made is given whole; of a song from Instagram's music library only the preview for visitors is taken, because Instagram marks those as not to be saved. Keep it so. **This is the only use of the internet, and must stay so:** the editor's own page is blocked from the network (`setBlockNetworkLoads`). MP3 is made by Mediabunny's MP3 encoder (MPL-2.0, contains LAME, LGPL).

## Hook, outro and music

These follow the desktop app's Visual hook, Outro and Add audio pages. `web/hook.js` draws the opening and the end card, for the preview and the saved video alike. For the opening words, `web/cutout.js` cuts the person out of the first seconds in the background, and `drawPerson` in `export.js` puts them in front of the words. `web/music.js` mixes the music under the voice and makes the hook's two sounds itself; the desktop app's own shutter, which is not in this repository, can come with the private words file. The person picks a music folder once; Android then lets the app read that folder and nothing else, so no permission is needed.

The song is a bar on the timeline. `S.music` holds which part of it is heard: `start` is a second of the song, `from` and `to` are seconds of the finished video (`to` is null for "until the video ends"). `songBar` in `app.js` turns this into the bar that is drawn and mixed, `songAfter` works out every drag. Tapped, the bar gets ends to trim it, and below it a strip with the whole song, whose frame chooses the part.

## Stabilising

`web/steady.js` follows about 130 points from frame to frame, works out how the camera moved, and finds a smooth way through that movement that stays within the chosen crop. The whole video gets one fixed crop, the smallest that hides every edge. `steadied` draws a frame with its own correction, in the preview and in the saved video.

## Keeping the work

`web/keep.js` writes the choices to a file a moment after every change, and keeps the cleaned sound and the measured shake in the browser's database. On the next start the page offers Continue: Android remembers the video and hands it over without showing the picker. If Android stops the page, for example when memory runs out, `onRenderProcessGone` starts it again. The sound of the edit is mixed in `web/mixwork.js`, away from the screen, and only once after the last move of a slider.

## Trying a version on a laptop
`laptop/` runs the same page in a phone-sized Chrome or Edge window on Windows; `phone.py` does what the Android side does
(files, music folder, saving, keeping work, speech to text). After `build.sh`, `laptop/pack.sh NAME` makes the zip.
`laptop/latest.json` names the newest zip and its SHA-256, and the laptop version fetches it by itself when it starts.

The title (`S.title`) counts in seconds of the finished video, so it stays at the start when pauses are cut later; `seconds: null` means until the end. It also shows during the intro words, where subtitles do not.
