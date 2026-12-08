package pichat;

import static org.junit.jupiter.api.Assertions.assertEquals;

import android.webkit.PermissionRequest;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("the microphone permission decision")
class MicPermissionTest {
  @Test
  @DisplayName("grants the WebView its audio capture once Android has granted the mic")
  void granted_mic_grants_the_request() {
    assertEquals(
        MicPermission.Action.GRANT,
        MicPermission.decide(
            new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE}, /* micGranted= */ true));
  }

  @Test
  @DisplayName("asks Android for the mic when the WebView wants audio without it")
  void missing_mic_asks_android() {
    assertEquals(
        MicPermission.Action.ASK,
        MicPermission.decide(
            new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE}, /* micGranted= */ false));
  }

  @Test
  @DisplayName("denies requests that are not about audio")
  void other_resources_are_denied() {
    assertEquals(
        MicPermission.Action.DENY,
        MicPermission.decide(
            new String[] {PermissionRequest.RESOURCE_VIDEO_CAPTURE}, /* micGranted= */ true));
    assertEquals(
        MicPermission.Action.DENY, MicPermission.decide(new String[] {}, /* micGranted= */ true));
  }
}
