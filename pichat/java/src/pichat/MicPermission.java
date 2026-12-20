package pichat;

import android.webkit.PermissionRequest;

/**
 * What to do with a WebView permission request: the app answers audio capture itself, with
 * Android's runtime mic permission; everything else is denied.
 */
public final class MicPermission {
  /** The three answers a WebView permission request can get. */
  public enum Action {
    /** Android already granted the mic: hand the WebView its audio. */
    GRANT,
    /** The WebView wants audio but Android has not granted the mic: ask the user. */
    ASK,
    /** Not about audio: refuse. */
    DENY,
  }

  private MicPermission() {}

  /**
   * @param resources the origins the WebView asked for
   * @param micGranted whether Android's RECORD_AUDIO permission is held
   * @return what the request should get
   */
  public static Action decide(String[] resources, boolean micGranted) {
    for (String resource : resources) {
      if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
        return micGranted ? Action.GRANT : Action.ASK;
      }
    }
    return Action.DENY;
  }
}
