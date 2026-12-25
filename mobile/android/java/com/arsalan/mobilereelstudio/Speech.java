package com.arsalan.mobilereelstudio;

import com.k2fsa.sherpa.onnx.OfflineModelConfig;
import com.k2fsa.sherpa.onnx.OfflineNemoEncDecCtcModelConfig;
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
 * Turns speech into text on the phone, with sherpa-onnx. There is a set of files for each job: AI4Bharat's IndicConformer
 * writes down Kokni and Hindi, OpenAI's Whisper large-v3-turbo English, and Whisper large-v3 puts Kokni and Hindi into
 * English, which the others cannot do. For Kokni the Marathi file is used: on real Kokni reels it did better than the
 * Konkani one.
 */
class Speech {
    private static final String INDIC = "https://huggingface.co/Gowtham-Docglasses-AI/indic-conformer-600m-sherpa-onnx-int8/resolve/main/";
    private static final long INDIC_SIZE = 658569148L;
    private static final long[] TURBO = {674716297L, 361080764L, 816730L}, LARGE = {766671985L, 1008265203L, 816730L};

    interface Progress {
        /** Bytes read so far of the downloaded file. */
        void at(long bytes);
    }

    private final File dir;
    private final boolean toEnglish;
    /** "mr" or "hi" for IndicConformer, null for Whisper. */
    private final String indic;
    /** The list of word pieces for IndicConformer, which is part of the app. */
    private final File pieces;
    /** What the app keeps from the official download, and how large each file is. */
    private final String[] names;
    private final long[] sizes;
    /** The official download, one file. */
    final String pack;
    private OfflineRecognizer engine;

    /** kind: "kokni", "hindi", "english" or "translate" (into English). */
    Speech(File dir, String kind, File pieces) {
        this.dir = dir;
        this.pieces = pieces;
        toEnglish = kind.equals("translate");
        indic = kind.equals("kokni") ? "mr" : kind.equals("hindi") ? "hi" : null;
        if (indic != null) {
            names = new String[] {"indicconformer-" + indic + ".int8.onnx"};
            sizes = new long[] {INDIC_SIZE};
            pack = INDIC + names[0] + "?download=true";
            return;
        }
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

    /** Puts the downloaded file into the app's own storage: a .tar.bz2 is unpacked, IndicConformer is one plain file. */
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
        if (indic != null) {
            copy(counted);
            return;
        }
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

    private void copy(InputStream from) throws IOException {
        byte[] buf = new byte[1 << 20], end = new byte[2048];
        long size = 0;
        try (OutputStream to = new FileOutputStream(new File(dir, names[0]))) {
            for (int n; (n = from.read(buf)) > 0; size += n) {
                to.write(buf, 0, n);
                int keep = Math.min(n, end.length);                         // the last bytes say which language it is for
                System.arraycopy(end, keep, end, 0, end.length - keep);
                System.arraycopy(buf, n - keep, end, end.length - keep, keep);
            }
        } catch (IOException e) {
            remove();
            throw e;
        }
        if (size == INDIC_SIZE && new String(end, "ISO-8859-1").contains(indic + "-masked")) return;
        remove();
        throw new IOException("this is a different file. It should be " + names[0]);
    }

    private static void fill(InputStream in, byte[] to) throws IOException {
        for (int at = 0, n; at < to.length; at += n) {
            n = in.read(to, at, to.length - at);
            if (n < 0) throw new EOFException();
        }
    }

    /**
     * @param pcm       16 kHz, 16-bit little-endian, at most 30 seconds
     * @return what was heard; IndicConformer also says when each piece of a word begins
     */
    OfflineRecognizerResult hear(byte[] pcm) {
        if (engine == null) {
            OfflineModelConfig model = new OfflineModelConfig();
            if (indic != null) {
                model.setNemo(new OfflineNemoEncDecCtcModelConfig());
                model.getNemo().setModel(new File(dir, names[0]).getPath());
                model.setTokens(pieces.getPath());
            } else {
                OfflineWhisperModelConfig whisper = new OfflineWhisperModelConfig();
                whisper.setEncoder(new File(dir, names[0]).getPath());
                whisper.setDecoder(new File(dir, names[1]).getPath());
                whisper.setLanguage(toEnglish ? "hi" : "");
                whisper.setTask(toEnglish ? "translate" : "transcribe");
                model.setWhisper(whisper);
                model.setTokens(new File(dir, names[2]).getPath());
                model.setModelType("whisper");
            }
            model.setNumThreads(Math.max(2, Math.min(6, Runtime.getRuntime().availableProcessors() - 2)));
            OfflineRecognizerConfig config = new OfflineRecognizerConfig();
            config.setModelConfig(model);
            engine = new OfflineRecognizer(null, config);
        }
        float[] x = new float[pcm.length / 2];
        for (int i = 0; i < x.length; i++) x[i] = (short) (pcm[2 * i] & 0xff | pcm[2 * i + 1] << 8) / 32768f;
        OfflineStream s = engine.createStream();
        try {
            if (indic == null) {
                if (!toEnglish) s.setOption("language_candidates", "en");
                s.setOption("max_tokens_per_second", "30");                 // the usual limit can cut the text short
                s.setOption("max_context_tokens", "440");
            }
            s.acceptWaveform(x, 16000);
            engine.decode(s);
            return engine.getResult(s);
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
