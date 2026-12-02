package pichat;

import android.view.HapticFeedbackConstants;

/** Maps the web layer's haptic kinds onto Android's system haptic feedback constants. */
final class Haptics {
  /** Returned for kinds with no haptic; never passed to the system. */
  static final int NONE = -1;

  private Haptics() {}

  /**
   * @param kind a haptic kind from the web layer ({@code press}, {@code confirm}); may be null
   * @return the matching {@link HapticFeedbackConstants} value, or {@link #NONE}
   */
  static int feedbackFor(String kind) {
    if ("press".equals(kind)) {
      return HapticFeedbackConstants.LONG_PRESS;
    }
    if ("confirm".equals(kind)) {
      return HapticFeedbackConstants.CONFIRM;
    }
    return NONE;
  }
}
