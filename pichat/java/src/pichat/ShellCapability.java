package pichat;

import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;

/**
 * Who may use the shell bridge. Android injects {@code window.PiChatShell} into every frame of the
 * WebView, artifact frames included, so the bridge itself cannot tell the app from a model-written
 * component. Each main-frame page start mints a fresh token; the app page alone may claim it, once,
 * and every bridge call must carry it. The app claims it as it boots, before any artifact frame can
 * exist; a frame on another origin cannot read the app's variables, so it never learns it.
 *
 * <p>Thread-safe: page starts arrive on the main thread, bridge calls on binder threads.
 */
final class ShellCapability {
  private final SecureRandom random;

  private String token;

  private boolean claimable;

  private boolean claimed;

  /**
   * @param random the source of tokens
   */
  ShellCapability(SecureRandom random) {
    this.random = random;
  }

  /**
   * A new main-frame page started loading: the previous token stops working and a new one waits for
   * its claim, but only when the page is the app itself.
   *
   * @param url the page's url as the WebView reports it; may be null
   */
  synchronized void pageStarted(String url) {
    token = ClientSecret.create(random);
    claimable = isAppPage(url);
    claimed = false;
  }

  /**
   * @return the page's token for its first caller on the app page; null for every later caller, and
   *     for any caller on another page
   */
  synchronized String claim() {
    if (!claimable || claimed) {
      return null;
    }
    claimed = true;
    return token;
  }

  /**
   * @param presented the token a bridge call carries; may be null
   * @return true only for the current page's claimed token
   */
  synchronized boolean admits(String presented) {
    if (!claimed || presented == null || token == null) {
      return false;
    }
    return MessageDigest.isEqual(
        token.getBytes(StandardCharsets.US_ASCII), presented.getBytes(StandardCharsets.US_ASCII));
  }

  /**
   * @param url a main-frame url; may be null
   * @return true only for pi-serve's root page, the app, with any query or fragment
   */
  static boolean isAppPage(String url) {
    if (url == null || !ShellPolicy.staysInShell(url)) {
      return false;
    }
    try {
      String path = new URI(url).getRawPath();
      return "/".equals(path);
    } catch (URISyntaxException e) {
      return false;
    }
  }
}
