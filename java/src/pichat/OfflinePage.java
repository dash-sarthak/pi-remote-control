package pichat;

/** The page the shell shows while pi-serve is unreachable; it retries on its own. */
final class OfflinePage {
  /** The app's background color (tokens.css {@code --background}, zinc-950). */
  static final String BACKGROUND = "#09090b";

  private OfflinePage() {}

  /**
   * @return a self-contained html document that explains how to start pi-serve and reloads {@link
   *     ShellPolicy#HOME} every two seconds
   */
  static String html() {
    return "<!doctype html><html><head><meta charset=\"utf-8\">"
        + "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
        + "<meta http-equiv=\"refresh\" content=\"2;url="
        + ShellPolicy.HOME
        + "\"><style>body{margin:0;min-height:100vh;display:flex;align-items:center;"
        + "justify-content:center;background:"
        + BACKGROUND
        + ";color:#a1a1aa;font:16px/1.5 system-ui,sans-serif;text-align:center;padding:2rem;"
        + "box-sizing:border-box}h1{color:#fafafa;font-size:1.25rem;font-weight:600}"
        + "code{color:#fafafa}</style></head><body><div><h1>pi-serve is not running</h1>"
        + "<p>A supervisor restarts it automatically; this page retries every two seconds.</p>"
        + "<p>To start it right now, run <code>just restart</code> in Termux.</p></div>"
        + "</body></html>";
  }
}
