package com.arsalan.mobilereelstudio;

import com.k2fsa.sherpa.onnx.OfflineModelConfig;
import com.k2fsa.sherpa.onnx.OfflineRecognizer;
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig;
import com.k2fsa.sherpa.onnx.OfflineRecognizerResult;
import com.k2fsa.sherpa.onnx.OfflineStream;
import com.k2fsa.sherpa.onnx.OfflineWhisperModelConfig;

import org.apache.commons.compress.compressors.bzip2.BZip2CompressorInputStream;

import java.io.BufferedInputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Turns speech into text on the phone with OpenAI's Whisper, run by sherpa-onnx. There are two sets of files: the quick
 * large-v3-turbo writes down what is said, and large-v3 puts Hindi and Kokni into English, which turbo cannot do.
 */
class Speech {
    private static final long[] TURBO = {674716297L, 361080764L, 816730L}, LARGE = {766671985L, 1008265203L, 816730L};

    interface Progress {
        /** Bytes read so far of the downloaded file. */
        void at(long bytes);
    }

    private final File dir;
    private final boolean toEnglish;
    /** What the app keeps from the official download, and how large each file is. */
    private final String[] names;
    private final long[] sizes;
    /** The official download, one file. */
    final String pack;
    private OfflineRecognizer engine;

    Speech(File dir, boolean toEnglish) {
        this.dir = dir;
        this.toEnglish = toEnglish;
        String model = toEnglish ? "large-v3" : "turbo";
        names = new String[] {model + "-encoder.int8.onnx", model + "-decoder.int8.onnx", model + "-tokens.txt"};
        sizes = toEnglish ? LARGE : TURBO;
        pack = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-whisper-" + model + ".tar.bz2";
    }

    boolean ready() {
        for (int i = 0; i < names.length; i++) if (new File(dir, names[i]).length() != sizes[i]) return false;
        return true;
    }

    /** Is the engine loaded? Loading it needs a lot of free memory. */
    boolean awake() {
        return engine != null;
    }

    void remove() {
        close();
        for (String name : names) new File(dir, name).delete();
    }

    /** Unpacks the downloaded .tar.bz2 into the app's own storage. */
    void unpack(InputStream download, final Progress progress) throws IOException {
        remove();
        dir.mkdirs();
        InputStream counted = new BufferedInputStream(download, 1 << 16) {
            private long total;

            @Override
            public synchronized int read(byte[] b, int off, int len) throws IOException {
                int n = super.read(b, off, len);
                if (n > 0) progress.at(total += n);
                return n;
            }

            @Override
            public synchronized int read() throws IOException {
                int c = super.read();
                if (c >= 0 && (++total & 0xffff) == 0) progress.at(total);
                return c;
            }
        };
        try (InputStream tar = new BZip2CompressorInputStream(counted)) {
            byte[] head = new byte[512], buf = new byte[1 << 16];
            while (true) {
                fill(tar, head);
                if (head[0] == 0) break;                                    // the end of a tar file is empty blocks
                String name = new String(head, 0, 100, "US-ASCII").trim();
                long size = Long.parseLong(new String(head, 124, 12, "US-ASCII").replace("\0", "").trim(), 8);
                int which = -1;
                for (int i = 0; i < names.length; i++) if (name.endsWith("/" + names[i])) which = i;
                try (OutputStream out = which < 0 ? null : new FileOutputStream(new File(dir, names[which]))) {
                    for (long left = (size + 511) / 512 * 512, want = size; left > 0; ) {
                        int n = tar.read(buf, 0, (int) Math.min(buf.length, left));
                        if (n < 0) throw new EOFException();
                        if (out != null && want > 0) out.write(buf, 0, (int) Math.min(n, want));
                        left -= n;
                        want -= n;
                    }
                }
                if (ready()) return;
            }
        } catch (IOException | RuntimeException e) {
            remove();
            throw e;
        }
        remove();
        throw new IOException("this is a different file");
    }

    private static void fill(InputStream in, byte[] to) throws IOException {
        for (int at = 0, n; at < to.length; at += n) {
            n = in.read(to, at, to.length - at);
            if (n < 0) throw new EOFException();
        }
    }

    /**
     * @param pcm       16 kHz, 16-bit little-endian, at most 30 seconds
     * @param languages the languages it may be, such as "hi,en"; the engine picks one of them for this piece
     * @return the text and the language that was picked
     */
    String[] hear(byte[] pcm, String languages) {
        if (engine == null) {
            OfflineWhisperModelConfig whisper = new OfflineWhisperModelConfig();
            whisper.setEncoder(new File(dir, names[0]).getPath());
            whisper.setDecoder(new File(dir, names[1]).getPath());
            whisper.setLanguage(toEnglish ? "hi" : "");
            whisper.setTask(toEnglish ? "translate" : "transcribe");
            OfflineModelConfig model = new OfflineModelConfig();
            model.setWhisper(whisper);
            model.setTokens(new File(dir, names[2]).getPath());
            model.setModelType("whisper");
            model.setNumThreads(Math.max(2, Math.min(6, Runtime.getRuntime().availableProcessors() - 2)));
            OfflineRecognizerConfig config = new OfflineRecognizerConfig();
            config.setModelConfig(model);
            engine = new OfflineRecognizer(null, config);
        }
        float[] x = new float[pcm.length / 2];
        for (int i = 0; i < x.length; i++) x[i] = (short) (pcm[2 * i] & 0xff | pcm[2 * i + 1] << 8) / 32768f;
        OfflineStream s = engine.createStream();
        try {
            if (!toEnglish) s.setOption("language_candidates", languages);
            // Hindi letters take many more tokens than English; the usual limit would cut the text short.
            s.setOption("max_tokens_per_second", "30");
            s.setOption("max_context_tokens", "440");
            s.acceptWaveform(x, 16000);
            engine.decode(s);
            OfflineRecognizerResult r = engine.getResult(s);
            return new String[] {r.getText().trim(), r.getLang().replaceAll("[^a-z]", "")};
        } finally {
            s.release();
        }
    }

    /** Gives the memory back; the engine needs 1 to 2 GB while it works. */
    void close() {
        if (engine != null) engine.release();
        engine = null;
    }
}
