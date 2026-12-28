package com.arsalan.mobilereelstudio;

import android.app.Activity;
import android.app.ActivityManager;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.UriPermission;
import android.content.SharedPreferences;
import android.content.res.AssetFileDescriptor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.WindowManager;
import android.database.Cursor;
import android.provider.DocumentsContract;
import android.util.Log;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import com.k2fsa.sherpa.onnx.OfflineRecognizerResult;

import org.json.JSONArray;
import org.json.JSONObject;

/** Shows the app's own pages, opens the video picker and puts finished videos in the gallery. */
public class MainActivity extends Activity {
    /** Reserved by Google for pages packed inside an app; it never reaches the internet. */
    private static final String HOST = "appassets.androidplatform.net";
    private static final int PICK_VIDEO = 1, PICK_PACK = 2, PICK_FOLDER = 3, PICK_AUDIO_FOLDER = 4;
    /** Pages ask for a song by this path and the song's id. */
    private static final String MUSIC = "/music/";
    /** Pages ask for the copy of a project's video by this path and the project's id. */
    private static final String PROJECT = "/project/";
    /** The page asks for the reel that was fetched last by this path. */
    private static final String REEL = "/reel";
    private WebView web;
    /** Used on the main thread only. */
    private Reel reel;
    /** The page's process was stopped by Android and the app started it again. */
    private static boolean restarted;
    /** The video of the project that the page is opening, so the picker is not needed. */
    private volatile Uri wantedVideo;
    /** The video that the page got last. */
    private volatile Uri chosen;
    /** The clips of the vlog that the page is opening. */
    private volatile Uri[] wantedClips;
    /** Every clip that the page got since the app was started. */
    private final Set<Uri> handed = Collections.synchronizedSet(new LinkedHashSet<Uri>());
    /** The picker that is open is for a video, and not for a script or a word list; and for the clips of a vlog. */
    private boolean forVideo, forClips, forSound;
    private ValueCallback<Uri[]> picker;
    /** The speech packs: kokni, hindi, english and translate. */
    private final Map<String, Speech> packs = new HashMap<>();
    /** The pack the person is choosing a file for. */
    private Speech choosing;
    /** The speech engine is used from this one thread only. */
    private final ExecutorService listener = Executors.newSingleThreadExecutor();

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        File files = getNoBackupFilesDir(), pieces = new File(files, "speech-tokens.txt");
        try (InputStream from = getAssets().open("web/speech-tokens.txt"); OutputStream to = new FileOutputStream(pieces)) {
            byte[] buf = new byte[1 << 16];
            for (int n; (n = from.read(buf)) > 0; ) to.write(buf, 0, n);
        } catch (IOException e) {
            Log.w("MobileReelStudio", e);
        }
        packs.put("kokni", new Speech(new File(files, "kokni"), "kokni", pieces));
        packs.put("hindi", new Speech(new File(files, "hindi"), "hindi", pieces));
        packs.put("english", new Speech(new File(files, "speech"), "english", pieces));       // these two folders keep
        packs.put("translate", new Speech(new File(files, "english"), "translate", pieces));  // the names of older versions
        web = new WebView(this);
        web.setBackgroundColor(0xff0b0b0c);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setBlockNetworkLoads(true);                                      // editing stays offline: only Reel uses the internet
        s.setTextZoom(100);
        web.addJavascriptInterface(new Phone(), "Phone");
        web.setWebViewClient(new Pages());
        web.setWebChromeClient(new Chooser());
        setContentView(web);
        web.loadUrl("https://" + HOST + "/index.html");
    }

    @Override
    protected void onStop() {
        web.evaluateJavascript("window.onHide && window.onHide()", null);
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        if (reel != null) reel.stop();
        web.destroy();
        web = null;
        listener.shutdown();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.onBack ? window.onBack() : false", new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String handled) {
                if (!"true".equals(handled)) moveTaskToBack(true);   // the edit stays open in the background
            }
        });
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request == PICK_PACK) {
            if (result == RESULT_OK && data != null && data.getData() != null) unpack(data.getData());
            return;
        }
        if (request == PICK_FOLDER) {
            if (result == RESULT_OK && data != null && data.getData() != null) keepFolder(data.getData());
            return;
        }
        if (request == PICK_AUDIO_FOLDER) {
            if (result == RESULT_OK && data != null && data.getData() != null) keepAudioFolder(data.getData());
            return;
        }
        if (request != PICK_VIDEO || picker == null) return;
        if (forClips) {
            Uri[] clips = result == RESULT_OK && data != null ? all(data) : null;
            if (clips != null) for (Uri clip : clips) keepVideo(clip);
            if (clips != null) Collections.addAll(handed, clips);
            picker.onReceiveValue(clips);
            picker = null;
            return;
        }
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        if (uri != null && forVideo && !forSound) {
            keepVideo(uri);
            chosen = uri;
        }
        picker.onReceiveValue(uri == null ? null : new Uri[] {uri});
        picker = null;
    }

    /** The folder for audio stays writable after a restart. Music may use the same folder, so a right is never given back here. */
    private void keepAudioFolder(Uri folder) {
        try {
            getContentResolver().takePersistableUriPermission(folder, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (SecurityException e) {
            tell("onAudioFolder", object("error", "the phone does not let the app write there"));
            return;
        }
        getPreferences(MODE_PRIVATE).edit().putString("audio", folder.toString()).apply();
        tell("onAudioFolder", new JSONObject());
    }

    /** Where audio is saved, or null when none is chosen or the app may not write there any more. */
    private Uri audioFolder() {
        String s = getPreferences(MODE_PRIVATE).getString("audio", null);
        if (s != null) for (UriPermission p : getContentResolver().getPersistedUriPermissions()) if (p.isWritePermission() && p.getUri().toString().equals(s)) return p.getUri();
        return null;
    }

    /** The music folder stays readable after a restart. The app can read this folder and nothing else on the phone. */
    private void keepFolder(Uri folder) {
        Uri old = musicFolder();
        try {
            getContentResolver().takePersistableUriPermission(folder, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (old != null && !old.equals(folder) && !old.equals(audioFolder())) getContentResolver().releasePersistableUriPermission(old, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (SecurityException ignored) {
            // the new folder then works until the app is closed; an old one may be gone already
        }
        getPreferences(MODE_PRIVATE).edit().putString("music", folder.toString()).apply();
        tell("onMusic", new JSONObject());
    }

    /** Keeps the right to read the chosen video, so that a project can be continued later without choosing it again. */
    private void keepVideo(Uri video) {
        try {
            getContentResolver().takePersistableUriPermission(video, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (SecurityException e) {
            Log.w("MobileReelStudio", e);                                  // some apps do not allow it; own() then keeps a copy
        }
    }

    /** The files chosen in the picker. One alone comes in another place than several. */
    private static Uri[] all(Intent data) {
        ClipData several = data.getClipData();
        if (several == null) return data.getData() == null ? null : new Uri[] {data.getData()};
        Uri[] out = new Uri[several.getItemCount()];
        for (int i = 0; i < out.length; i++) out[i] = several.getItemAt(i).getUri();
        return out;
    }

    /** May this video still be read after the app was closed? */
    private boolean stays(Uri video) {
        for (UriPermission p : getContentResolver().getPersistedUriPermissions()) if (p.isReadPermission() && p.getUri().equals(video)) return true;
        return false;
    }

    /**
     * The video of a project, or null when it can no longer be read. of is its name and size, "reel.mp4|12345": what was
     * noted for the project is only used when it is that video. If not, it is looked for among all videos chosen before.
     */
    private Uri videoOf(String id, String of) {
        String s = getPreferences(MODE_PRIVATE).getString("video:" + id, null);
        if (s != null && isVideo(Uri.parse(s), of)) return Uri.parse(s);
        for (UriPermission p : getContentResolver().getPersistedUriPermissions()) if (p.isReadPermission() && isVideo(p.getUri(), of)) return p.getUri();
        return null;
    }

    private boolean isVideo(Uri uri, String of) {
        try (AssetFileDescriptor f = getContentResolver().openAssetFileDescriptor(uri, "r")) {
            if (f == null) return false;
            long size = f.getLength();
            return size < 0 ? of.startsWith(nameOf(uri) + "|") : of.endsWith("|" + size);
        } catch (IOException | RuntimeException e) {
            return false;                                                  // moved, deleted, or a folder
        }
    }

    private String nameOf(Uri uri) {
        try (Cursor c = getContentResolver().query(uri, new String[] {OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            return c != null && c.moveToFirst() ? c.getString(0) : "";
        }
    }

    private File reelFile() {
        return new File(getCacheDir(), "reel.mp4");
    }

    /** A file of a project: its work (.json), what the list shows (.card) or a copy of its video (.video). */
    private File project(String id, String end) {
        File folder = new File(getFilesDir(), "projects");
        folder.mkdirs();
        return new File(folder, id.replaceAll("[^a-z0-9]", "") + end);
    }

    private Uri musicFolder() {
        String s = getPreferences(MODE_PRIVATE).getString("music", null);
        return s == null ? null : Uri.parse(s);
    }

    /** Calls a function of the page with one object. */
    private void tell(final String function, final JSONObject what) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (web != null) web.evaluateJavascript("window." + function + "(" + what + ")", null);
            }
        });
    }

    private static JSONObject object(Object... pairs) {
        try {
            JSONObject o = new JSONObject();
            for (int i = 0; i < pairs.length; i += 2) o.put((String) pairs[i], pairs[i + 1]);
            return o;
        } catch (org.json.JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    private void unpack(final Uri file) {
        final Speech pack = choosing;
        tell("onPack", object("part", 0));
        listener.execute(new Runnable() {
            @Override
            public void run() {
                try (AssetFileDescriptor from = getContentResolver().openAssetFileDescriptor(file, "r")) {
                    if (from == null) throw new IOException("the file could not be read");
                    final long size = Math.max(1, from.getLength());
                    try (InputStream in = from.createInputStream()) {
                        pack.unpack(in, new Speech.Progress() {
                            private int last;

                            @Override
                            public void at(long bytes) {
                                int part = (int) (100 * bytes / size);
                                if (part <= last) return;
                                last = part;
                                tell("onPack", object("part", Math.min(1, part / 100.0)));
                            }
                        });
                    }
                    tell("onPack", object("ready", true));
                } catch (IOException | RuntimeException e) {
                    tell("onPack", object("error", reason(e)));
                }
            }
        });
    }

    private static String reason(Throwable e) {
        String m = e.getMessage();
        return m != null && m.contains("ENOSPC") ? "the phone is out of storage" : m == null ? e.toString() : m;
    }

    private class Chooser extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (picker != null) picker.onReceiveValue(null);
            picker = callback;
            boolean clips = params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
            if (clips && wantedClips != null) {
                Uri[] ready = wantedClips;
                wantedClips = null;
                picker = null;
                Collections.addAll(handed, ready);
                callback.onReceiveValue(ready);
                return true;
            }
            if (!clips && wantedVideo != null) {
                chosen = wantedVideo;
                wantedVideo = null;
                picker = null;
                callback.onReceiveValue(new Uri[] {chosen});
                return true;
            }
            forVideo = wanted(params).startsWith("video");
            forClips = clips;
            forSound = params.getAcceptTypes().length > 1;                 // only its sound is wanted, once: no right to it is kept
            if (forVideo && openGallery(clips)) return true;
            // This picker, unlike the simpler one, lets the app open the same video again later.
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(wanted(params)).putExtra(Intent.EXTRA_ALLOW_MULTIPLE, clips)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            try {
                startActivityForResult(i, PICK_VIDEO);
            } catch (ActivityNotFoundException e) {
                picker = null;
                return false;
            }
            return true;
        }
    }

    /**
     * Shows the phone's own gallery picker with the videos and albums. It needs no permission, and the app may keep the
     * right to read what was chosen, as with the file picker. False on phones without it; they get the file picker.
     */
    private boolean openGallery(boolean several) {
        // MediaStore.ACTION_PICK_IMAGES and EXTRA_PICK_IMAGES_MAX, by value because they are newer than the build tools.
        Intent i = new Intent("android.provider.action.PICK_IMAGES").setType("video/*")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        if (several) i.putExtra("android.provider.extra.PICK_IMAGES_MAX", 50);   // Android refuses more than 100
        try {
            startActivityForResult(i, PICK_VIDEO);
            return true;
        } catch (ActivityNotFoundException e) {
            return false;
        }
    }

    /** The page asks for a video, or for a text file when a script is opened. */
    private static String wanted(WebChromeClient.FileChooserParams params) {
        String[] types = params.getAcceptTypes();
        String first = types.length > 0 ? types[0] : "";
        return first.startsWith("text") ? "text/*" : first.startsWith("application") ? "*/*" : "video/*";   // phones do not agree on the type of a .json file
    }

    private class Pages extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri u = request.getUrl();
            if (!HOST.equals(u.getHost())) return null;
            try {
                if (u.getPath().startsWith(MUSIC)) {
                    InputStream song = null;
                    try {
                        song = getContentResolver().openInputStream(DocumentsContract.buildDocumentUriUsingTree(musicFolder(), u.getPath().substring(MUSIC.length())));
                    } catch (RuntimeException e) {
                        Log.w("MobileReelStudio", e);                      // the folder was removed, or may not be read any more
                    }
                    if (song == null) throw new IOException("no such song");
                    return new WebResourceResponse("application/octet-stream", null, song);
                }
                if (u.getPath().equals(REEL)) return new WebResourceResponse("application/octet-stream", null, new FileInputStream(reelFile()));
                if (u.getPath().startsWith(PROJECT)) return new WebResourceResponse("application/octet-stream", null, new FileInputStream(project(u.getPath().substring(PROJECT.length()), ".video")));
                return new WebResourceResponse(type(u.getPath()), "utf-8", getAssets().open("web" + u.getPath()));
            } catch (IOException e) {
                WebResourceResponse none = new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
                none.setStatusCodeAndReasonPhrase(404, "Not Found");
                return none;
            }
        }

        /** Android stopped the page, for example because memory ran out. Without this the whole app would close. */
        @SuppressWarnings("unused")
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            restarted = true;
            recreate();
            return true;
        }

        private String type(String path) {
            if (path.endsWith(".html")) return "text/html";
            if (path.endsWith(".js") || path.endsWith(".mjs")) return "text/javascript";
            if (path.endsWith(".css")) return "text/css";
            if (path.endsWith(".wasm")) return "application/wasm";
            return "application/octet-stream";
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, String url) {
            return !HOST.equals(Uri.parse(url).getHost());
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame()) return;
            new AlertDialog.Builder(MainActivity.this).setTitle("MobileReelStudio could not start")
                    .setMessage(String.valueOf(error)).setPositiveButton("Close", null).show();
        }
    }

    /** Called from the page as window.Phone. Methods that can fail return null when fine, else the reason. */
    public class Phone {
        private final File temp = new File(getCacheDir(), "saving.mp4");
        private RandomAccessFile out;
        private Uri saved;
        private String savedType = "video/mp4";

        /**
         * Makes the video of a project ready. "file": the next request for a file gets it. "copy": the page can load it from
         * PROJECT + id. "lost": it can no longer be read and has to be chosen again.
         */
        @JavascriptInterface
        public String again(String id, String of) {
            chosen = null;                                                 // whatever was opened before is not this project's
            wantedVideo = videoOf(id, of);
            if (wantedVideo != null) return "file";
            File copy = project(id, ".video");
            return of.endsWith("|" + copy.length()) ? "copy" : "lost";
        }

        /**
         * Makes the clips of a vlog ready. clips: [{clip, of}]. Says for each one what again() says; a copy is at
         * PROJECT + id + "x" + clip, and the next request for clips gets all that are "file".
         */
        @JavascriptInterface
        public String gather(String id, String clips) {
            JSONArray how = new JSONArray();
            List<Uri> found = new ArrayList<>();
            try {
                JSONArray list = new JSONArray(clips);
                for (int i = 0; i < list.length(); i++) {
                    String clip = list.getJSONObject(i).getString("clip"), of = list.getJSONObject(i).getString("of");
                    Uri video = videoOf(id + "." + clip, of);
                    if (video != null) found.add(video);
                    how.put(video != null ? "file" : of.endsWith("|" + project(id + "x" + clip, ".video").length()) ? "copy" : "lost");
                }
            } catch (org.json.JSONException e) {
                throw new IllegalArgumentException(e);
            }
            wantedClips = found.isEmpty() ? null : found.toArray(new Uri[0]);
            return how.toString();
        }

        /** These clips belong to this vlog. clips: [{clip, of}] */
        @JavascriptInterface
        public void ownClips(String id, String clips) {
            try {
                JSONArray list = new JSONArray(clips);
                for (int i = 0; i < list.length(); i++) {
                    String clip = list.getJSONObject(i).getString("clip"), of = list.getJSONObject(i).getString("of");
                    for (Uri video : handed.toArray(new Uri[0])) {
                        if (!isVideo(video, of)) continue;
                        own("video:" + id + "." + clip, video, project(id + "x" + clip, ".video"));
                        break;
                    }
                }
            } catch (org.json.JSONException e) {
                throw new IllegalArgumentException(e);
            }
        }

        /** True once, after the page had to be started again. */
        @JavascriptInterface
        public boolean restarted() {
            boolean was = restarted;
            restarted = false;
            return was;
        }

        /** The projects as a list of what keepCard got. */
        @JavascriptInterface
        public String projects() {
            File old = new File(getFilesDir(), "work.json");               // from versions that kept one video only
            if (old.exists() && old.renameTo(project("first", ".json"))) {
                SharedPreferences kept = getPreferences(MODE_PRIVATE);
                kept.edit().putString("video:first", kept.getString("video", null)).apply();
            }
            JSONArray list = new JSONArray();
            File[] all = project("x", "").getParentFile().listFiles();
            for (File f : all == null ? new File[0] : all) {
                String name = f.getName();
                if (!name.endsWith(".json")) continue;
                String id = name.substring(0, name.length() - 5);
                try {
                    list.put(new JSONObject(read(project(id, ".card"))));
                } catch (IOException | org.json.JSONException e) {
                    list.put(object("id", id, "edited", f.lastModified()));
                }
            }
            return list.toString();
        }

        /** Keeps the work of a project. */
        @JavascriptInterface
        public String keep(String id, String work) {
            return write(project(id, ".json"), work);
        }

        /** Keeps what the list of projects shows. */
        @JavascriptInterface
        public String keepCard(String id, String card) {
            return write(project(id, ".card"), card);
        }

        @JavascriptInterface
        public String kept(String id) {
            try {
                return read(project(id, ".json"));
            } catch (IOException e) {
                return "null";
            }
        }

        /** The video that was handed over last belongs to this project. */
        @JavascriptInterface
        public void own(String id) {
            if (chosen != null) own("video:" + id, chosen, project(id, ".video"));   // null: opened from its copy
        }

        /** Notes where a video is. If it may only be read until the app is closed, a copy is kept. */
        private void own(final String key, final Uri video, final File copy) {
            getPreferences(MODE_PRIVATE).edit().putString(key, video.toString()).apply();
            if (stays(video)) return;
            new Thread() {
                @Override
                public void run() {
                    File next = new File(copy.getPath() + ".new");
                    try (AssetFileDescriptor f = getContentResolver().openAssetFileDescriptor(video, "r")) {
                        if (f == null || f.getLength() == copy.length()) return;
                        if (f.getLength() > getFilesDir().getUsableSpace() - (1L << 30)) return;   // leaves 1 GB free
                        try (InputStream from = f.createInputStream(); OutputStream to = new FileOutputStream(next)) {
                            byte[] buf = new byte[1 << 20];
                            for (int n; (n = from.read(buf)) > 0; ) to.write(buf, 0, n);
                        }
                        if (getPreferences(MODE_PRIVATE).contains(key)) next.renameTo(copy);
                    } catch (IOException | RuntimeException e) {
                        Log.w("MobileReelStudio", e);
                    } finally {
                        next.delete();
                    }
                }
            }.start();
        }

        /** Deletes a project. The video itself stays where it is. */
        @JavascriptInterface
        public void drop(String id) {
            SharedPreferences kept = getPreferences(MODE_PRIVATE);
            SharedPreferences.Editor less = kept.edit();
            Set<String> videos = new HashSet<>();
            for (Map.Entry<String, ?> one : kept.getAll().entrySet()) {
                if (!one.getKey().equals("video:" + id) && !one.getKey().startsWith("video:" + id + ".")) continue;
                videos.add(String.valueOf(one.getValue()));
                less.remove(one.getKey());
            }
            less.apply();
            for (String end : new String[] {".json", ".card", ".video"}) project(id, end).delete();
            File[] files = project(id, "").getParentFile().listFiles();
            if (files != null) for (File f : files) if (f.getName().startsWith(project(id, "x").getName()) && f.getName().contains(".video")) f.delete();
            for (String video : videos) {
                if (kept.getAll().containsValue(video)) continue;
                try {
                    getContentResolver().releasePersistableUriPermission(Uri.parse(video), Intent.FLAG_GRANT_READ_URI_PERMISSION);
                } catch (SecurityException ignored) {
                    // it was not held any more
                }
            }
        }

        private String read(File f) throws IOException {
            return new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
        }

        /** The old file is only replaced once the new one is complete and really on the storage. */
        private synchronized String write(File f, String text) {
            File next = new File(f.getPath() + ".new");
            try (FileOutputStream to = new FileOutputStream(next)) {
                to.write(text.getBytes(StandardCharsets.UTF_8));
                to.getFD().sync();
            } catch (IOException e) {
                Log.w("MobileReelStudio", e);
                return reason(e);
            }
            return next.renameTo(f) ? null : "the file could not be replaced";
        }

        /** Opens the folder picker. onMusic is called when a folder was chosen. */
        @JavascriptInterface
        public String musicPick() {
            try {
                startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION), PICK_FOLDER);
                return null;
            } catch (ActivityNotFoundException e) {
                return reason(e);
            }
        }

        /** The audio files in the chosen folder: {folder, files: [{id, name}]}, {} when none is chosen yet, or {error}. */
        @JavascriptInterface
        public String musicList() {
            Uri tree = musicFolder();
            if (tree == null) return "{}";
            JSONArray files = new JSONArray();
            String id = DocumentsContract.getTreeDocumentId(tree), folder = id.substring(Math.max(id.lastIndexOf('/'), id.lastIndexOf(':')) + 1);
            String[] columns = {DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE};
            try (Cursor c = getContentResolver().query(DocumentsContract.buildChildDocumentsUriUsingTree(tree, id), columns, null, null, null)) {
                if (c == null) throw new IOException("the folder did not answer");
                while (c.moveToNext()) {
                    String name = String.valueOf(c.getString(1)), mime = String.valueOf(c.getString(2));
                    if (mime.startsWith("audio/") || name.toLowerCase(Locale.ROOT).matches(".*\\.(mp3|wav|m4a|aac|ogg|opus|flac|mka)")) files.put(object("id", c.getString(0), "name", name));
                }
                return object("folder", folder, "files", files).toString();
            } catch (IOException | RuntimeException e) {
                return object("folder", folder, "error", reason(e)).toString();
            }
        }

        @JavascriptInterface
        public String begin() {
            discard();
            try {
                out = new RandomAccessFile(temp, "rw");
                return null;
            } catch (IOException e) {
                return reason(e);
            }
        }

        @JavascriptInterface
        public String write(String position, String base64) {
            try {
                out.seek(Long.parseLong(position));
                out.write(Base64.decode(base64, Base64.DEFAULT));
                return null;
            } catch (IOException e) {
                return reason(e);
            }
        }

        @JavascriptInterface
        public String finish(String name) {
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, "video/mp4");
            v.put("relative_path", "Movies/MobileReelStudio");
            v.put("is_pending", 1);
            Uri uri = null;
            try {
                out.close();
                out = null;
                uri = getContentResolver().insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, v);
                if (uri == null) throw new IOException("the gallery refused the video");
                try (InputStream from = new FileInputStream(temp); OutputStream to = getContentResolver().openOutputStream(uri)) {
                    if (to == null) throw new IOException("the gallery refused the video");
                    byte[] buf = new byte[1 << 20];
                    for (int n; (n = from.read(buf)) > 0; ) to.write(buf, 0, n);
                }
                ContentValues ready = new ContentValues();
                ready.put("is_pending", 0);
                getContentResolver().update(uri, ready, null, null);
                saved = uri;
                savedType = "video/mp4";
                discard();
                return null;
            } catch (IOException | RuntimeException e) {
                if (uri != null) getContentResolver().delete(uri, null, null);
                return reason(e);
            }
        }

        @JavascriptInterface
        public void discard() {
            try {
                if (out != null) out.close();
            } catch (IOException ignored) {
                // the file is deleted next anyway
            }
            out = null;
            temp.delete();
        }

        @JavascriptInterface
        public void share() {
            if (saved == null) return;
            Intent i = new Intent(Intent.ACTION_SEND).setType(savedType).putExtra(Intent.EXTRA_STREAM, saved)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(Intent.createChooser(i, savedType.startsWith("video") ? "Share video" : "Share audio"));
        }

        /** Opens the folder picker for audio. onAudioFolder is called when a folder was chosen. */
        @JavascriptInterface
        public String audioPick() {
            try {
                startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION), PICK_AUDIO_FOLDER);
                return null;
            } catch (ActivityNotFoundException e) {
                return reason(e);
            }
        }

        /** Where audio is saved: {name, place}, or {} when no folder is chosen. */
        @JavascriptInterface
        public String audioFolder() {
            Uri tree = MainActivity.this.audioFolder();
            if (tree == null) return "{}";
            String id = DocumentsContract.getTreeDocumentId(tree), path = id.substring(id.indexOf(':') + 1), root = id.startsWith("primary:") ? "Phone" : "Memory card";
            int cut = path.lastIndexOf('/');
            return object("name", path.isEmpty() ? root : path.substring(cut + 1), "place", path.isEmpty() ? "" : cut < 0 ? root : root + ", " + path.substring(0, cut).replace("/", ", ")).toString();
        }

        /** Puts what begin() and write() made in the chosen folder. Android adds a number when the name is taken. Returns {name} or {error}. */
        @JavascriptInterface
        public String audioSave(String name) {
            Uri tree = MainActivity.this.audioFolder(), uri = null;
            try {
                out.close();
                out = null;
                if (tree == null) throw new IOException("the folder may not be used any more. Choose it again");
                String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(name.lastIndexOf('.') + 1));
                if (mime == null) mime = "application/octet-stream";
                uri = DocumentsContract.createDocument(getContentResolver(), DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree)), mime, name);
                if (uri == null) throw new IOException("the folder refused the file");
                try (InputStream from = new FileInputStream(temp); OutputStream to = getContentResolver().openOutputStream(uri)) {
                    if (to == null) throw new IOException("the folder refused the file");
                    byte[] buf = new byte[1 << 20];
                    for (int n; (n = from.read(buf)) > 0; ) to.write(buf, 0, n);
                }
                String real = nameOf(uri);
                saved = uri;
                savedType = mime.startsWith("audio/") ? mime : "audio/*";
                discard();
                return object("name", real == null || real.isEmpty() ? name : real).toString();
            } catch (IOException | RuntimeException e) {
                Log.w("MobileReelStudio", e);
                try {
                    if (uri != null) DocumentsContract.deleteDocument(getContentResolver(), uri);
                } catch (Exception ignored) {                              // FileNotFoundException too, which the old build tools do not know of
                    // the unfinished file stays then
                }
                return object("error", e instanceof IllegalArgumentException ? "the folder is not there any more. Choose it again" : reason(e)).toString();
            }
        }

        /** What was copied last, because Android does not let the page itself read it. */
        @JavascriptInterface
        public String paste() {
            ClipData copied = ((ClipboardManager) getSystemService(CLIPBOARD_SERVICE)).getPrimaryClip();
            CharSequence text = copied == null || copied.getItemCount() == 0 ? null : copied.getItemAt(0).coerceToText(MainActivity.this);
            return text == null ? "" : text.toString();
        }

        /** Gets a reel. The page hears about it through onReel, and then loads REEL. */
        @JavascriptInterface
        public void reel(final String link) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (reel != null) reel.stop();
                    try {
                        reel = new Reel(MainActivity.this, reelFile(), new Reel.Listener() {
                            @Override
                            public void part(double part) {
                                tell("onReel", object("part", part));
                            }

                            @Override
                            public void ready(JSONObject found) {
                                tell("onReel", object("ready", true, "by", found.optString("by"), "name", found.optString("name"), "preview", found.optBoolean("preview")));
                            }

                            @Override
                            public void failed(String why) {
                                tell("onReel", object("error", why));
                            }
                        });
                        reel.start(link);
                    } catch (IOException | RuntimeException e) {
                        Log.w("MobileReelStudio", e);
                        tell("onReel", object("error", reason(e)));
                    }
                }
            });
        }

        @JavascriptInterface
        public void reelStop() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (reel != null) reel.stop();
                }
            });
        }

        @JavascriptInterface
        public void awake(final boolean on) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            });
        }

        /** Is the speech pack on this phone? There is one for each language, and one for putting Kokni and Hindi into English. */
        @JavascriptInterface
        public boolean packReady(String kind) {
            return packs.get(kind).ready();
        }

        /** Opens the download in the phone's browser, because this app itself uses the internet for nothing but reels. */
        @JavascriptInterface
        public String packGet(String kind) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(packs.get(kind).pack)));
                return null;
            } catch (ActivityNotFoundException e) {
                return "no browser was found";
            }
        }

        /** Lets the person choose the downloaded file. The page hears about it through onPack. */
        @JavascriptInterface
        public String packOpen(String kind) {
            choosing = packs.get(kind);
            try {
                startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), PICK_PACK);
                return null;
            } catch (ActivityNotFoundException e) {
                return "no file app was found";
            }
        }

        @JavascriptInterface
        public void packRemove(final String kind) {
            listener.execute(new Runnable() {
                @Override
                public void run() {
                    packs.get(kind).remove();
                    tell("onPack", object("ready", false));
                }
            });
        }

        /** Writes down one piece of speech. The page gets the answer through onHeard. */
        @JavascriptInterface
        public void hear(final int id, final String base64, final String kind) {
            listener.execute(new Runnable() {
                @Override
                public void run() {
                    Speech speech = packs.get(kind);
                    try {
                        if (!speech.awake()) {
                            ActivityManager.MemoryInfo memory = new ActivityManager.MemoryInfo();
                            ((ActivityManager) getSystemService(ACTIVITY_SERVICE)).getMemoryInfo(memory);
                            if (memory.availMem < (kind.equals("translate") ? 2600L : kind.equals("english") ? 1700L : 1300L) << 20) throw new IOException("the phone is low on memory. Close other apps and try again");
                        }
                        OfflineRecognizerResult r = speech.hear(Base64.decode(base64, Base64.DEFAULT));
                        JSONObject heard = object("id", id, "text", r.getText().trim(), "lang", r.getLang().replaceAll("[^a-z]", ""));
                        if (!kind.equals("english") && !kind.equals("translate")) heard.put("tokens", new JSONArray(r.getTokens())).put("times", new JSONArray(r.getTimestamps()));
                        tell("onHeard", heard);
                    } catch (IOException | RuntimeException | org.json.JSONException | LinkageError e) {
                        tell("onHeard", object("id", id, "error", reason(e)));
                    }
                }
            });
        }

        /** Frees the memory the speech engine used. */
        @JavascriptInterface
        public void hearDone() {
            listener.execute(new Runnable() {
                @Override
                public void run() {
                    for (Speech pack : packs.values()) pack.close();
                }
            });
        }
    }
}
