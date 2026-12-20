package dev.pirc.shell;

/**
 * Which keyboard height the shell pads for. Some keyboards (seen on this phone) report a taller
 * height for the whole slide when they re-open, and correct it only after the slide ends; padding
 * by the report made the composer rise too far, then drop. While a keyboard slides open, this
 * keeps the height it last settled at; otherwise, and on the first opening, it trusts the report.
 */
final class KeyboardHeight {
  private int settled;
  private boolean sliding;

  /** The keyboard has started to slide in or out. */
  void slideStarted() {
    sliding = true;
  }

  /**
   * The keyboard's slide has ended.
   *
   * @param reported keyboard inset in device pixels the window reports now
   * @param visible whether the keyboard counts as shown
   */
  void slideEnded(int reported, boolean visible) {
    sliding = false;
    if (visible && reported > 0) {
      settled = reported;
    }
  }

  /**
   * @param reported keyboard inset in device pixels from the latest window insets
   * @param visible whether the keyboard counts as shown
   * @return the keyboard height to pad for: zero while hidden, the last settled height while it
   *     slides open (once known), else the report, which then counts as settled
   */
  int height(int reported, boolean visible) {
    if (!visible || reported == 0) {
      return 0;
    }
    if (sliding && settled > 0) {
      return settled;
    }
    if (!sliding) {
      settled = reported;
    }
    return reported;
  }
}
