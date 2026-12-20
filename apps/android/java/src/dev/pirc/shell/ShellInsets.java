package dev.pirc.shell;

/** Turns the window's system bar and keyboard insets into page clearance and shell padding. */
final class ShellInsets {
  private ShellInsets() {}

  /**
   * The page always clears the full navigation bar itself, keyboard or not; the shell's root
   * padding ({@link #keyboardPadding}) covers only what of the keyboard rises above the bar, so
   * the two never hand over when the keyboard settles.
   *
   * @param top status bar (and cutout) inset in device pixels
   * @param bottom navigation bar inset in device pixels
   * @param density device pixels per css pixel
   * @return {@code {top, bottom}} in css pixels, rounded
   */
  static int[] cssInsets(int top, int bottom, float density) {
    return new int[] {Math.round(top / density), Math.round(bottom / density)};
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
   * The shell root's bottom padding for a keyboard. The page clears the navigation bar itself, so
   * pad plus bar always totals {@code max(keyboard, bar)}: the composer sits flush on the
   * keyboard.
   *
   * @param keyboard keyboard inset in device pixels, which includes the navigation bar it covers
   * @param bar navigation bar (and cutout) inset in device pixels
   * @return the bottom padding to apply to the shell's root
   */
  static int keyboardPadding(int keyboard, int bar) {
    return Math.max(0, keyboard - bar);
  }
}
