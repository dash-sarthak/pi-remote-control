package pichat;

import android.annotation.SuppressLint;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import java.io.IOException;
import java.io.OutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.net.ssl.HttpsURLConnection;

/**
 * The dictation microphone: records raw pcm — mono, sixteen-bit, 16 kHz — and streams it to
 * pi-serve, one small post per hundred milliseconds, so the server holds the whole recording and
 * the web layer never moves audio. Why a thread: {@link AudioRecord#read} blocks for every buffer,
 * and the posts ride the same single-threaded executor, which keeps the chunks in order.
 */
final class Mic {
  private static final int SAMPLE_RATE = 16000;
  private static final int READ_BYTES = 3200; // 100 ms of mono sixteen-bit pcm

  private final ExecutorService streamer = Executors.newSingleThreadExecutor();
  private final AtomicBoolean recording = new AtomicBoolean(false);

  /**
   * @type Future
   */
  private Future<?> stream;

  private AudioRecord record;

  private volatile double level = 0;

  /** The last chunk's loudness, 0..1; zero while not recording. */
  double level() {
    return level;
  }

  /**
   * The loudness of one pcm chunk, as 0..1: the root mean square of its sixteen-bit samples against
   * full scale. Pure; the read loop calls it per chunk so the page can draw a waveform.
   *
   * @param buffer the pcm bytes
   * @param length how many bytes of the buffer are audio
   * @return 0 for silence up to 1 for full scale
   */
  static double levelFor(byte[] buffer, int length) {
    int samples = length / 2;
    if (samples == 0) {
      return 0.0;
    }
    double sum = 0;
    for (int i = 0; i + 1 < length; i += 2) {
      int sample = (short) ((buffer[i] & 0xff) | (buffer[i + 1] << 8));
      sum += (double) sample * sample;
    }
    return Math.min(1.0, Math.sqrt(sum / samples) / 32768);
  }

  /**
   * Starts recording and streaming to pi-serve; the first chunk truncates whatever an earlier
   * dictation left there.
   *
   * @param url where the chunks go, on pi-serve
   * @param link the pinned way to pi-serve; a server that cannot prove it holds the key gets no
   *     audio
   * @return why the mic refused, or {@code null} when it is recording
   */
  String start(String url, PiServeLink link) {
    if (recording.get()) {
      return null; // already recording; the page's tap toggles, not doubles
    }
    int minBuffer =
        AudioRecord.getMinBufferSize(
            SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
    if (minBuffer <= 0) {
      return "busy";
    }
    @SuppressLint("MissingPermission")
    AudioRecord opened =
        new AudioRecord(
            MediaRecorder.AudioSource.MIC,
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            minBuffer * 2);
    if (opened.getState() != AudioRecord.STATE_INITIALIZED) {
      opened.release();
      return "denied";
    }
    record = opened;
    recording.set(true);
    byte[] buffer = new byte[READ_BYTES];
    boolean[] first = {true};
    stream =
        streamer.submit(
            () -> {
              record.startRecording();
              try {
                while (recording.get()) {
                  int read = record.read(buffer, 0, buffer.length);
                  if (read > 0) {
                    level = levelFor(buffer, read);
                    post(url, link, buffer, read, first[0], false);
                  }
                  first[0] = false;
                }
                post(url, link, buffer, 0, first[0], true);
              } catch (IOException ignored) {
                // pi-serve is down; the pass answers nothing and the page shows why
              } finally {
                level = 0;
                record.stop();
                record.release();
              }
            });
    return null;
  }

  /** Stops recording and blocks until the tail chunk has reached pi-serve. */
  void stop() {
    recording.set(false);
    Future<?> tail = stream;
    if (tail != null) {
      try {
        tail.get();
      } catch (Exception ignored) {
        // the stream already ended some other way
      }
      stream = null;
    }
  }

  /** Stops any recording and frees the stream thread; the shell is going away. */
  void shutdown() {
    stop();
    streamer.shutdown();
  }

  /**
   * Posts one chunk of raw pcm to pi-serve.
   *
   * @param url where the chunks go
   * @param link the pinned way to pi-serve
   * @param buffer the pcm bytes
   * @param length how many bytes of the buffer are audio
   * @param start whether this chunk begins a new recording
   * @param done whether this is the recording's last, empty chunk
   */
  private void post(
      String url, PiServeLink link, byte[] buffer, int length, boolean start, boolean done)
      throws IOException {
    HttpsURLConnection connection = link.open(url);
    connection.setRequestMethod("POST");
    connection.setDoOutput(true);
    connection.setRequestProperty("Content-Type", "application/octet-stream");
    if (start) {
      connection.setRequestProperty("X-Voice-Start", "1");
    }
    if (done) {
      connection.setRequestProperty("X-Voice-Done", "1");
    }
    connection.setFixedLengthStreamingMode(length);
    try (OutputStream out = connection.getOutputStream()) {
      out.write(buffer, 0, length);
    }
    connection.getResponseCode();
    connection.disconnect();
  }
}
