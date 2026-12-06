package pichat;

import android.view.HapticFeedbackConstants;

/** Maps the web layer's haptic kinds onto Android's system haptic feedback constants. */
final class Haptics {
  /** Returned for kinds with no haptic; never passed to the system. */
  static final int NONE = -1;

  /**
   * Flags for every haptic the page asks for. The WebView's own haptics are off ({@code
   * setHapticFeedbackEnabled(false)}): it buzzed on every long press the page took over, a beat
   * before the page's own press haptic, so a long press vibrated twice.
   */
  static final int FLAGS = HapticFeedbackConstants.FLAG_IGNORE_VIEW_SETTING;

  private Haptics() {}

  /**
   * @param kind a haptic kind from the web layer ({@code press}, {@code confirm}, and a selection
   *     end passing a {@code word}, {@code sentence} or {@code paragraph}); may be null
   * @return the matching {@link HapticFeedbackConstants} value, or {@link #NONE}
   */
  static int feedbackFor(String kind) {
    if ("press".equals(kind)) {
      return HapticFeedbackConstants.LONG_PRESS;
    }
    if ("confirm".equals(kind)) {
      return HapticFeedbackConstants.CONFIRM;
    }
    if ("word".equals(kind)) {
      return HapticFeedbackConstants.TEXT_HANDLE_MOVE;
    }
    if ("sentence".equals(kind)) {
      return HapticFeedbackConstants.CONTEXT_CLICK;
    }
    if ("paragraph".equals(kind)) {
      return HapticFeedbackConstants.VIRTUAL_KEY;
    }
    return NONE;
  }
}
