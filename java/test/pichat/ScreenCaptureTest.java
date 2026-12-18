package pichat;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("app screen captures")
class ScreenCaptureTest {
  private static final String ID = "3f2b8c1e-9a4d-4c2b-8e1f-0a1b2c3d4e5f";

  @Test
  @DisplayName("accepts the capture ids pi-serve mints")
  void accepts_minted_ids() {
    assertTrue(ScreenCapture.isCaptureId(ID));
  }

  @Test
  @DisplayName("refuses ids that could reach past their place in a url or script")
  void refuses_unsafe_ids() {
    assertFalse(ScreenCapture.isCaptureId("x'); alert(1); ('"));
    assertFalse(ScreenCapture.isCaptureId("../sessions"));
    assertFalse(ScreenCapture.isCaptureId(""));
    assertFalse(ScreenCapture.isCaptureId(null));
  }

  @Test
  @DisplayName("posts the capture back to pi-serve on loopback")
  void uploads_to_pi_serve() {
    assertEquals("https://127.0.0.1:7777/api/captures/" + ID, ScreenCapture.uploadUrl(ID));
  }

  @Test
  @DisplayName("tells the page the capture is done, so it can take a fixture down")
  void reports_done_to_the_page() {
    assertEquals(
        "typeof window.piChatCaptured === 'function' && window.piChatCaptured('" + ID + "')",
        ScreenCapture.doneScript(ID));
  }

  @Test
  @DisplayName("reports a failure as a json error pi-serve relays to the model")
  void failure_is_json() {
    assertEquals(
        "{\"error\":\"PixelCopy failed: \\\"2\\\" \\\\ ok\"}",
        ScreenCapture.errorJson("PixelCopy failed: \"2\" \\ ok"));
  }
}
