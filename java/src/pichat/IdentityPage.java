package pichat;

/**
 * The page the shell shows when the server on pi-serve's address could not prove it holds
 * pi-serve's key (see {@link ServerPin}); it checks again on its own.
 */
final class IdentityPage {
  private IdentityPage() {}

  /**
   * @return a self-contained html document that explains the refusal, how to fix a changed key, and
   *     reloads {@link ShellPolicy#HOME} every five seconds
   */
  static String html() {
    return "<!doctype html><html><head><meta charset=\"utf-8\">"
        + "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
        + "<meta http-equiv=\"refresh\" content=\"5;url="
        + ShellPolicy.HOME
        + "\"><style>body{margin:0;min-height:100vh;display:flex;align-items:center;"
        + "justify-content:center;background:"
        + OfflinePage.BACKGROUND
        + ";color:#adadad;font:16px/1.5 system-ui,sans-serif;text-align:center;padding:2rem;"
        + "box-sizing:border-box}h1{color:#f2f4f8;font-size:1.25rem;font-weight:600}"
        + "code{color:#f2f4f8}</style></head><body><div>"
        + "<h1>The server could not prove it is your pi-serve</h1>"
        + "<p>PiChat refused to connect: whatever answers on 127.0.0.1:7777 does not hold the key "
        + "this app was built for. Nothing was sent to it.</p>"
        + "<p>If you made pi-serve a new key (<code>~/.pichat/identity</code>), rebuild the app "
        + "with <code>just apk</code> and install it again.</p>"
        + "<p>This page checks again every five seconds.</p></div></body></html>";
  }
}
