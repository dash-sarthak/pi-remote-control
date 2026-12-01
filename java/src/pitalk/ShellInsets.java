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
}
