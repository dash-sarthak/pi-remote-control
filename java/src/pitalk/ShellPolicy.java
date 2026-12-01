package pitalk;

import java.net.URI;
import java.net.URISyntaxException;

/** Decides which navigations the shell's WebView keeps and which it hands to the system. */
final class ShellPolicy {
  /** The pi-serve root the shell loads; loopback only, never a LAN address. */
  static final String HOME = "http://127.0.0.1:7777/";

  private ShellPolicy() {}

  /**
   * Whether {@code url} belongs to pi-serve and should load inside the shell.
   *
   * @param url a navigation target as reported by the WebView
   * @return true only for plain http on 127.0.0.1:7777; false for anything else, including
   *     malformed urls
   */
  static boolean staysInShell(String url) {
    try {
      URI uri = new URI(url);
      return "http".equals(uri.getScheme())
          && "127.0.0.1".equals(uri.getHost())
          && uri.getPort() == 7777;
    } catch (URISyntaxException e) {
      return false;
    }
  }
}
