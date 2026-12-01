package pitalk;

/** Turns the window's system bar and keyboard insets into css variables for the page. */
final class ShellInsets {
  private ShellInsets() {}

  /**
   * @param top status bar (and cutout) inset in device pixels
   * @param bottom navigation bar inset in device pixels
   * @param keyboard keyboard inset in device pixels, also mid-animation; the shell pads the WebView
   *     by it, so the page only clears what of the navigation bar the keyboard does not yet cover
   * @param density device pixels per css pixel
   * @return {@code {top, bottom}} in css pixels, rounded
   */
  static int[] cssInsets(int top, int bottom, int keyboard, float density) {
    return new int[] {
      Math.round(top / density), Math.round(Math.max(0, bottom - keyboard) / density)
    };
  }

  /**
   * @param css {@code {top, bottom}} in css pixels, as from {@link #cssInsets}
   * @return javascript that sets {@code --shell-inset-top} and {@code --shell-inset-bottom} on the
   *     document root
   */
  static String script(int[] css) {
    return "document.documentElement.style.setProperty('--shell-inset-top','"
        + css[0]
        + "px');"
        + "document.documentElement.style.setProperty('--shell-inset-bottom','"
        + css[1]
        + "px');";
  }

  /**
   * Mid-animation keyboard padding. While the keyboard slides, the page still clears the full
   * navigation bar (the shell reports insets only once the slide ends, so the page is not re-styled
   * every frame), so the shell pads only the part of the keyboard above the bar. The composer rides
   * the keyboard exactly, and the page's own clearance takes over seamlessly at the end: pad plus
   * bar always totals {@code max(keyboard, bar)}.
   *
   * @param keyboard keyboard inset in device pixels, mid-animation
   * @param bar navigation bar (and cutout) inset in device pixels
   * @return the bottom padding to apply to the shell's root for this frame
   */
  static int followPadding(int keyboard, int bar) {
    return Math.max(0, keyboard - bar);
  }
}
