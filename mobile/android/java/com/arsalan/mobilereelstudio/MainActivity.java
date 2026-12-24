package com.arsalan.mobilereelstudio;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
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
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;

/** Shows the app's own pages, opens the video picker and puts finished videos in the gallery. */
public class MainActivity extends Activity {
    /** Reserved by Google for pages packed inside an app; it never reaches the internet. */
    private static final String HOST = "appassets.androidplatform.net";
    private static final int PICK_VIDEO = 1;
    private WebView web;
    private ValueCallback<Uri[]> picker;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        web.setBackgroundColor(0xff16211f);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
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
        web.destroy();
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
        if (request != PICK_VIDEO || picker == null) return;
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        picker.onReceiveValue(uri == null ? null : new Uri[] {uri});
        picker = null;
    }

    private class Chooser extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (picker != null) picker.onReceiveValue(null);
            picker = callback;
            Intent i = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType(wanted(params));
            try {
                startActivityForResult(i, PICK_VIDEO);
            } catch (ActivityNotFoundException e) {
                picker = null;
                return false;
            }
            return true;
        }
    }

    /** The page asks for a video, or for a text file when a script is opened. */
    private static String wanted(WebChromeClient.FileChooserParams params) {
        String[] types = params.getAcceptTypes();
        return types.length > 0 && types[0].startsWith("text") ? "text/*" : "video/*";
    }

    private class Pages extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri u = request.getUrl();
            if (!HOST.equals(u.getHost())) return null;
            try {
                return new WebResourceResponse(type(u.getPath()), "utf-8", getAssets().open("web" + u.getPath()));
            } catch (IOException e) {
                WebResourceResponse none = new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
                none.setStatusCodeAndReasonPhrase(404, "Not Found");
                return none;
            }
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
            Intent i = new Intent(Intent.ACTION_SEND).setType("video/mp4").putExtra(Intent.EXTRA_STREAM, saved)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(Intent.createChooser(i, "Share video"));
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

        private String reason(Exception e) {
            String m = e.getMessage();
            return m != null && m.contains("ENOSPC") ? "the phone is out of storage" : m == null ? e.toString() : m;
        }
    }
}
