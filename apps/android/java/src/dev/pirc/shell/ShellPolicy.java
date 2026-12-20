package dev.pirc.shell;

import java.net.URI;
import java.net.URISyntaxException;

/** The shell's rules about its page, pure so the JVM specs can pin them (ported from PiChat). */
final class ShellPolicy {
  private ShellPolicy() {}

  /**
   * Whether a url is the app page itself: the asset server's root over loopback http, any query.
   * Only that page may claim the bridge's capability ({@link ShellCapability}).
   *
   * @param url the page's url; may be null
   * @param port the port the asset server listens on
   * @return true for {@code http://127.0.0.1:<port>/} with any query
   */
  static boolean isAppPage(String url, int port) {
    if (url == null) {
      return false;
    }
    try {
      URI uri = new URI(url);
      return "http".equals(uri.getScheme())
          && "127.0.0.1".equals(uri.getHost())
          && uri.getPort() == port
          && "/".equals(uri.getRawPath());
    } catch (URISyntaxException e) {
      return false;
    }
  }

  /**
   * Whether the page consumed a Back press, given what {@code window.piChatBack()} evaluated to.
   *
   * @param jsResult the JSON-encoded result of the evaluation; may be null
   * @return true only when the page reported closing an overlay
   */
  static boolean pageHandledBack(String jsResult) {
    return "true".equals(jsResult);
  }
}
