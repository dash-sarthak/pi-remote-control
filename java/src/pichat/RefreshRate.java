package pichat;

/**
 * Chooses the display mode the shell's window asks for. Without a preference the phone's refresh
 * manager may hold the app at 60 Hz; asking for the fastest mode at the current resolution lets
 * every animation run at the panel's full rate.
 */
final class RefreshRate {
  /** {@code WindowManager.LayoutParams#preferredDisplayModeId}'s value for no preference. */
  static final int NO_PREFERENCE = 0;

  private RefreshRate() {}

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
