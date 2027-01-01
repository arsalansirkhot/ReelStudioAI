package com.arsalan.mobilereelstudio;

import android.app.Activity;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Gets the video of a public Instagram reel, or the sound of a public page of a sound, and is the only part of the app that uses the internet. It opens the reel's
 * public page in a hidden page of its own, which knows nothing of the app, reads there where the video is
 * (web/reelfind.js) and downloads it (web/reelget.js). Nobody is logged in, and nothing is sent but the link.
 */
class Reel {
    interface Listener {
        void part(double part);

        /** found: what reelfind.js gave, with the names by, name and preview. */
        void ready(JSONObject found);

        void failed(String why);
    }

    static final Pattern LINK = Pattern.compile("https://www\\.instagram\\.com/(share/(reel/|p/)?|reel/|p/|tv/|reels/audio/)([\\w-]+)/");
    private static final String BLOCKED = "Instagram did not give this reel. It may be private or removed, or Instagram is blocking downloads right now. Try again later, or save the video and use “From a video”.";
    private static final String GONE = "Instagram does not give this sound. It may have been removed.";
    private static final String OFFLINE = "Instagram could not be reached. Check that the phone is online, then try again.";
    private static final String FAILED = "The sound was found, but it could not be downloaded. Try again, and if it stays, send a picture of this.", FULL = "The phone is out of storage.";
    private static final int LOOK_EVERY = 500, LOOKS = 36;
    private static final long MOST = 1L << 30;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Activity activity;
    private final File to;
    private final Listener listener;
    private final String finder, getter;
    private WebView page;
    private String agent, code;
    /** Counts pages, so that a late answer of an earlier page is not taken for the present one. */
    private int turn;
    private boolean embed;
    /** The page is downloading, and must not go anywhere else. */
    private boolean getting;
    /** The link is of the page of a sound, not of a reel. */
    private boolean sound;
    private volatile boolean over;

    Reel(Activity activity, File to, Listener listener) throws IOException {
        this.activity = activity;
        this.to = to;
        this.listener = listener;
        finder = script("reelfind.js");
        getter = script("reelget.js");
    }

    private String script(String name) throws IOException {
        try (InputStream from = activity.getAssets().open("web/" + name)) {
            ByteArrayOutputStream text = new ByteArrayOutputStream();
            byte[] buf = new byte[1 << 13];
            for (int n; (n = from.read(buf)) > 0; ) text.write(buf, 0, n);
            return text.toString("UTF-8");
        }
    }

    /** On the main thread, like everything here but the download. */
    void start(String link) {
        Matcher m = LINK.matcher(link);
        if (!m.matches()) throw new IllegalArgumentException("not a reel");
        if (m.group(1).startsWith("share")) code = null;                   // Instagram leads on to the reel's own address
        else code = m.group(3);
        sound = m.group(1).equals("reels/audio/");
        page = new WebView(activity);
        WebSettings s = page.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        agent = s.getUserAgentString().replace("; wv)", ")").replaceAll("Version/[\\d.]+ ", "");   // the page for a browser, not the one that opens the Instagram app
        s.setUserAgentString(agent);
        page.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                Uri u = Uri.parse(url);
                String host = String.valueOf(u.getHost());
                return getting || !"https".equals(u.getScheme()) || !(host.equals("instagram.com") || host.endsWith(".instagram.com"));
            }

            @Override
            @SuppressWarnings("deprecation")
            public void onReceivedError(WebView view, int error, String text, String url) {   // only for the page itself
                if (getting) return;
                if (error == ERROR_HOST_LOOKUP || error == ERROR_CONNECT || error == ERROR_TIMEOUT || error == ERROR_IO) fail(OFFLINE);
            }
        });
        page.layout(0, 0, 1080, 1920);                                     // never shown, but the page needs a size
        open(code == null || sound ? link : "https://www.instagram.com/p/" + code + "/");   // this page asks for a login less often than /reel/
    }

    private void open(String address) {
        final int mine = ++turn;
        page.loadUrl(address);
        main.postDelayed(new Runnable() {
            private int looks;

            @Override
            public void run() {
                if (over || mine != turn) return;
                if (++looks > LOOKS) {
                    next();
                    return;
                }
                look(mine);
                main.postDelayed(this, LOOK_EVERY);
            }
        }, LOOK_EVERY);
    }

    private void look(final int mine) {
        if (page == null) return;
        if (code == null) {
            Matcher m = Pattern.compile("https://www\\.instagram\\.com/(?:[\\w.]+/)?(?:reels?|p|tv)/([\\w-]+)/?.*").matcher(String.valueOf(page.getUrl()));
            if (!m.matches() || m.group(1).equals("audio")) return;
            code = m.group(1);
        }
        page.evaluateJavascript(finder + "('" + code + "', " + sound + ")", new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String value) {
                if (over || mine != turn || value == null || value.equals("null")) return;
                try {
                    JSONObject found = new JSONObject(new JSONArray("[" + value + "]").getString(0));
                    if (found.optBoolean("login")) next();
                    else if (found.optBoolean("gone")) fail(GONE);
                    else download(found);
                } catch (JSONException e) {
                    fail(BLOCKED);
                }
            }
        });
    }

    /** The reel's own page did not help. Instagram also makes a small page of it for other websites to show. */
    private void next() {
        if (embed || sound || code == null) {
            fail(BLOCKED);
            return;
        }
        embed = true;
        open("https://www.instagram.com/reel/" + code + "/embed/captioned/");
    }

    private static boolean ours(URL u) {
        return u.getProtocol().equals("https") && (u.getHost().endsWith(".cdninstagram.com") || u.getHost().endsWith(".fbcdn.net"));
    }

    /** First with the hidden page, which has just reached Instagram, and if that fails with a plain download. */
    private void download(final JSONObject found) throws JSONException {
        final int mine = ++turn;
        getting = true;
        final JSONArray urls = new JSONArray();
        addAddress(urls, found.getString("url"));
        JSONArray more = found.optJSONArray("more");
        for (int i = 0; more != null && i < more.length() && urls.length() < 4; i++) addAddress(urls, more.getString(i));
        if (urls.length() == 0) {
            fail(FAILED + " (unknown address)");
            return;
        }
        final OutputStream out;
        try {
            out = new FileOutputStream(to);
        } catch (IOException e) {
            fail(FAILED + " (" + e.getMessage() + ")");
            return;
        }
        pull(mine, urls, found, out, 0, 0);
    }

    private static void addAddress(JSONArray urls, String address) {
        try {
            if (ours(new URL(address))) urls.put(address);
        } catch (IOException ignored) {
            // not an address
        }
    }

    /** Takes the next piece from the page. written: bytes so far; idle: how many times in a row there was nothing. */
    private void pull(final int mine, final JSONArray urls, final JSONObject found, final OutputStream out, final long written, final int idle) {
        if (over || mine != turn || page == null) {
            close(out);
            return;
        }
        page.evaluateJavascript(getter + "(" + urls + ")", new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String value) {
                if (over || mine != turn) {
                    close(out);
                    return;
                }
                String why;
                try {
                    JSONObject piece = new JSONObject(new JSONArray("[" + value + "]").getString(0));
                    if (!piece.has("error")) {
                        byte[] data = Base64.decode(piece.getString("data"), Base64.DEFAULT);
                        out.write(data);
                        long now = written + data.length, size = piece.optLong("size");
                        if (now > MOST) throw new IOException("too large");
                        if (size > 0 && data.length > 0) listener.part(Math.min(1, (double) now / size));
                        if (piece.optBoolean("end")) {
                            out.close();
                            if (now != piece.getLong("done")) throw new IOException("a piece is missing");
                            finish(found);
                            return;
                        }
                        final int still = data.length > 0 ? 0 : idle + 1;
                        final long next = now;
                        if (still > 700) throw new IOException("nothing came");   // the page itself gives up sooner
                        main.postDelayed(new Runnable() {
                            @Override
                            public void run() {
                                pull(mine, urls, found, out, next, still);
                            }
                        }, data.length > 0 ? 30 : 150);
                        return;
                    }
                    why = piece.getString("error");
                } catch (IOException | JSONException | IllegalArgumentException e) {
                    why = String.valueOf(e.getMessage());
                }
                close(out);
                if (why.contains("ENOSPC")) fail(FULL);
                else plain(urls, found, why);
            }
        });
    }

    private static void close(OutputStream out) {
        try {
            out.close();
        } catch (IOException ignored) {
            // the file is written again or not used
        }
    }

    private void finish(JSONObject found) {
        if (over) return;
        stop();
        listener.ready(found);
    }

    /** A download by the app itself. before: why the page could not. */
    private void plain(final JSONArray urls, final JSONObject found, final String before) {
        turn++;
        closePage();
        new Thread() {
            @Override
            public void run() {
                final StringBuilder why = new StringBuilder(before);
                for (int i = 0; i < urls.length() && !over; i++) {
                    try {
                        save(new URL(urls.getString(i)));
                        main.post(new Runnable() {
                            @Override
                            public void run() {
                                finish(found);
                            }
                        });
                        return;
                    } catch (IOException | JSONException | RuntimeException e) {
                        android.util.Log.w("MobileReelStudio", e);
                        why.append("; ").append(e.getClass().getSimpleName()).append(' ').append(e.getMessage());
                    }
                }
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        fail(why.indexOf("ENOSPC") >= 0 ? FULL : FAILED + " (" + (why.length() > 300 ? why.substring(0, 300) : why) + ")");
                    }
                });
            }
        }.start();
    }

    private void save(URL from) throws IOException {
        for (int hop = 0; hop < 5; hop++) {
            if (!ours(from)) throw new IOException("unknown address " + from.getHost());
            HttpURLConnection c = (HttpURLConnection) from.openConnection();
            c.setInstanceFollowRedirects(false);                           // followed here, to look at each address first
            c.setConnectTimeout(20000);
            c.setReadTimeout(20000);
            c.setRequestProperty("User-Agent", agent);
            try {
                int answer = c.getResponseCode();
                if (answer >= 300 && answer < 400 && c.getHeaderField("Location") != null) {
                    from = new URL(from, c.getHeaderField("Location"));
                    continue;
                }
                if (answer != 200) throw new IOException("answer " + answer);
                long size = c.getContentLengthLong(), done = 0, told = 0;
                try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(to)) {
                    byte[] buf = new byte[1 << 16];
                    for (int n; (n = in.read(buf)) > 0; ) {
                        if (over) return;
                        out.write(buf, 0, n);
                        done += n;
                        if (done > MOST) throw new IOException("too large");
                        if (size > 0 && done - told > size / 50) {
                            told = done;
                            listener.part((double) done / size);
                        }
                    }
                }
                if (done == 0 || done < size) throw new IOException("cut off");
                return;
            } finally {
                c.disconnect();
            }
        }
        throw new IOException("sent on too often");
    }

    private void fail(String why) {
        if (over) return;
        stop();
        listener.failed(why);
    }

    void stop() {
        over = true;
        closePage();
    }

    /** Instagram's cookies go too: the app keeps nothing of the visit. */
    private void closePage() {
        if (page == null) return;
        final WebView old = page;
        page = null;
        old.stopLoading();
        main.post(new Runnable() {                                         // not at once, because the page itself may be calling
            @Override
            public void run() {
                old.destroy();
            }
        });
        CookieManager.getInstance().removeAllCookies(null);
    }
}
