package com.arsalan.mobilereelstudio;

import android.app.Activity;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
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
 * (web/reelfind.js) and downloads it. Nobody is logged in, and nothing is sent but the link.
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
    private static final int LOOK_EVERY = 500, LOOKS = 36;
    private static final long MOST = 1L << 30;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Activity activity;
    private final File to;
    private final Listener listener;
    private final String finder;
    private WebView page;
    private String agent, code;
    /** Counts pages, so that a late answer of an earlier page is not taken for the present one. */
    private int turn;
    private boolean embed;
    /** The link is of the page of a sound, not of a reel. */
    private boolean sound;
    private volatile boolean over;

    Reel(Activity activity, File to, Listener listener) throws IOException {
        this.activity = activity;
        this.to = to;
        this.listener = listener;
        try (InputStream from = activity.getAssets().open("web/reelfind.js")) {
            ByteArrayOutputStream text = new ByteArrayOutputStream();
            byte[] buf = new byte[1 << 13];
            for (int n; (n = from.read(buf)) > 0; ) text.write(buf, 0, n);
            finder = text.toString("UTF-8");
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
                return !"https".equals(u.getScheme()) || !(host.equals("instagram.com") || host.endsWith(".instagram.com"));
            }

            @Override
            @SuppressWarnings("deprecation")
            public void onReceivedError(WebView view, int error, String text, String url) {   // only for the page itself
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
                    else download(found.getString("url"), found);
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

    private void download(final String address, final JSONObject found) {
        turn++;
        closePage();
        new Thread() {
            @Override
            public void run() {
                try {
                    URL from = new URL(address);
                    if (!ours(from)) throw new IOException("unknown address");
                    HttpURLConnection c = (HttpURLConnection) from.openConnection();
                    c.setInstanceFollowRedirects(false);
                    c.setConnectTimeout(20000);
                    c.setReadTimeout(20000);
                    c.setRequestProperty("User-Agent", agent);
                    try {
                        if (c.getResponseCode() != 200) throw new IOException("answer " + c.getResponseCode());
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
                        if (size > 0 && done < size) throw new IOException("cut off");
                    } finally {
                        c.disconnect();
                    }
                    if (over) return;
                    over = true;
                    listener.ready(found);
                } catch (IOException e) {
                    android.util.Log.w("MobileReelStudio", e);
                    final String why = e.getMessage() != null && e.getMessage().contains("ENOSPC") ? "The phone is out of storage." : "The reel could not be downloaded. Check that the phone is online, then try again.";
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            fail(why);
                        }
                    });
                }
            }
        }.start();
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
