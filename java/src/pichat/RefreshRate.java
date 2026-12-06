package pichat;

/**
 * Chooses the display mode the shell's window asks for. Without a preference the phone's refresh
 * manager may hold the app at 60 Hz; asking for the fastest mode at the current resolution lets
 * every animation run at the panel's full rate.
 */
final class RefreshRate {
  /** {@code WindowManager.LayoutParams#preferredDisplayModeId}'s value for no preference. */
  static final int NO_PREFERENCE = 0;

  /** Android 15, where {@code View#setRequestedFrameRate} and its categories arrived. */
  static final int FRAME_RATE_CATEGORIES_SDK = 35;

  /** The {@code View} constant for the high frame-rate category, read reflectively. */
  static final String HIGH_CATEGORY_FIELD = "REQUESTED_FRAME_RATE_CATEGORY_HIGH";

  private RefreshRate() {}

  /**
   * @param sdk the running {@code Build.VERSION.SDK_INT}
   * @return whether the WebView should vote for the high frame-rate category: a view that votes
   *     high makes the display run at its full rate whenever the view draws, and lets it idle when
   *     nothing moves. The display mode preference alone left animations at 60 Hz on the phone.
   */
  static boolean votesHighCategory(int sdk) {
    return sdk >= FRAME_RATE_CATEGORIES_SDK;
  }

  /** One display mode, as {@code android.view.Display.Mode} describes it. */
  static final class Mode {
    final int id;
    final int width;
    final int height;
    final float refreshRate;

    /**
     * @param id the mode's id
     * @param width its physical width in px
     * @param height its physical height in px
     * @param refreshRate its refresh rate in Hz
     */
    Mode(int id, int width, int height, float refreshRate) {
      this.id = id;
      this.width = width;
      this.height = height;
      this.refreshRate = refreshRate;
    }
  }

  /**
   * @param modes the display's supported modes
   * @param width the current mode's physical width in px
   * @param height the current mode's physical height in px
   * @return the id of the fastest mode at exactly that resolution, or {@link #NO_PREFERENCE} when
   *     none matches
   */
  static int fastestModeAt(Mode[] modes, int width, int height) {
    int best = NO_PREFERENCE;
    float bestRate = 0f;
    for (Mode mode : modes) {
      if (mode.width == width && mode.height == height && mode.refreshRate > bestRate) {
        best = mode.id;
        bestRate = mode.refreshRate;
      }
    }
    return best;
  }
}
