package pichat;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("the loudness of a pcm chunk")
class MicLevelTest {
  private static byte[] pcm16(int... samples) {
    byte[] out = new byte[samples.length * 2];
    for (int i = 0; i < samples.length; i++) {
      out[i * 2] = (byte) samples[i];
      out[i * 2 + 1] = (byte) (samples[i] >> 8);
    }
    return out;
  }

  @Test
  @DisplayName("silence reads as zero")
  void silence_reads_as_zero() {
    assertEquals(0.0, Mic.levelFor(pcm16(0, 0, 0, 0), 8));
  }

  @Test
  @DisplayName("a half-scale wave reads as one half")
  void half_scale_wave_reads_as_one_half() {
    assertEquals(0.5, Mic.levelFor(pcm16(16384, -16384, 16384, -16384), 8), 0.001);
  }

  @Test
  @DisplayName("full scale reads as one, never more")
  void full_scale_reads_as_one_never_more() {
    double level = Mic.levelFor(pcm16(32767, -32768, 32767, -32768), 8);
    assertTrue(level <= 1.0);
    assertTrue(level > 0.99);
  }

  @Test
  @DisplayName("odd trailing bytes are ignored")
  void odd_trailing_bytes_are_ignored() {
    assertEquals(0.0, Mic.levelFor(new byte[] {0, 0, 42}, 3));
  }

  @Test
  @DisplayName("an empty chunk reads as zero")
  void an_empty_chunk_reads_as_zero() {
    assertEquals(0.0, Mic.levelFor(new byte[0], 0));
  }
}
