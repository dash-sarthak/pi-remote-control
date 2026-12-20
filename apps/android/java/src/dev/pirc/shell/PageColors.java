package dev.pirc.shell;

/** The page's colors the shell paints before the page can. */
final class PageColors {
  private PageColors() {}

  /**
   * The WebView's base color, the page's dark screen (#161616, PiChat's proven value). White by
   * default, the WebView showed white wherever it had not painted while a window relayout moved the
   * page, so the keyboard's slide-in flashed over a white strip.
   */
  static final String WEB_BACKGROUND = "#161616";
}
