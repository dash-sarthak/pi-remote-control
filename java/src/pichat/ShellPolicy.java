package pichat;

import java.net.URI;
import java.net.URISyntaxException;

/** Decides which navigations the shell's WebView keeps and which it hands to the system. */
final class ShellPolicy {
  /** The pi-serve root the shell loads; loopback only, never a LAN address, https only. */
  static final String HOME = "https://127.0.0.1:7777/";

  private ShellPolicy() {}

  /**
   * Whether {@code url} belongs to pi-serve and should load inside the shell.
   *
   * @param url a navigation target as reported by the WebView
   * @return true only for https on 127.0.0.1:7777; false for anything else, including malformed
   *     urls
   */
  static boolean staysInShell(String url) {
    try {
      URI uri = new URI(url);
      return "https".equals(uri.getScheme())
          && "127.0.0.1".equals(uri.getHost())
          && uri.getPort() == 7777;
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
