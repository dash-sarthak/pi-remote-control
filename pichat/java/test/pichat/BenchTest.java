package pichat;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import android.view.MotionEvent;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("test bench runs")
class BenchTest {
  private static final String ID = "3f2b8c1e-9a4d-4c2b-8e1f-0a1b2c3d4e5f";

  @Test
  @DisplayName("turns the page's touch kinds into the finger's motion actions")
  void maps_touch_kinds() {
    assertEquals(MotionEvent.ACTION_DOWN, Bench.actionFor("down"));
    assertEquals(MotionEvent.ACTION_MOVE, Bench.actionFor("move"));
    assertEquals(MotionEvent.ACTION_UP, Bench.actionFor("up"));
  }

  @Test
  @DisplayName("ignores touch kinds it does not know")
  void ignores_unknown_kinds() {
    assertEquals(Bench.NO_ACTION, Bench.actionFor("tap"));
    assertEquals(Bench.NO_ACTION, Bench.actionFor(null));
  }

  @Test
  @DisplayName("places a touch given in css px on the device's pixels")
  void scales_css_to_device_pixels() {
    assertEquals(375f, Bench.toPixels(150f, 2.5f));
  }

  @Test
  @DisplayName("posts a run's frames to pi-serve on loopback and tells the page when they are in")
  void reports_frames() {
    assertEquals("https://127.0.0.1:7777/api/bench/" + ID + "/frames", Bench.framesUrl(ID));
    assertEquals(
        "typeof window.piChatBenchDone === 'function' && window.piChatBenchDone('" + ID + "')",
        Bench.doneScript(ID));
  }

  @Test
  @DisplayName("keeps a run's first 48 frames and drops the rest")
  void caps_frames() {
    assertTrue(BenchSheet.keeps(47));
    assertFalse(BenchSheet.keeps(48));
  }

  @Test
  @DisplayName("sizes the contact sheet to fit its frames, four to a row")
  void sizes_the_sheet() {
    assertArrayEquals(new int[] {1120, 1288}, BenchSheet.size(6, 1080, 2400));
  }

  @Test
  @DisplayName("makes a run of fewer frames than a row only as wide as its frames")
  void narrow_sheet_for_few_frames() {
    assertArrayEquals(new int[] {564, 648}, BenchSheet.size(2, 1080, 2400));
  }

  @Test
  @DisplayName("lays frames out left to right, then down, each with room for its label")
  void lays_out_cells() {
    assertArrayEquals(new int[] {8, 8}, BenchSheet.cellOrigin(0, 1080, 2400));
    assertArrayEquals(new int[] {842, 8}, BenchSheet.cellOrigin(3, 1080, 2400));
    assertArrayEquals(new int[] {8, 648}, BenchSheet.cellOrigin(4, 1080, 2400));
    assertEquals(600, BenchSheet.cellHeight(1080, 2400));
  }
}
