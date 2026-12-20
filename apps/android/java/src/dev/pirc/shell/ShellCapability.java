package dev.pirc.shell;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;

/**
 * Who may use the {@code window.PiChatShell} bridge (ported from PiChat). Android injects the bridge
 * into every frame of the WebView, so the bridge itself cannot tell the app from any other frame.
 * Each main-frame page start mints a fresh token; the app page alone may claim it, once, and every
 * bridge call must carry it. The app claims it as it boots (PiChat's bridge.js), before any other
 * frame can exist; a frame on another origin cannot read the app's variables, so it never learns it.
 *
 * <p>Thread-safe: page starts arrive on the main thread, bridge calls on binder threads.
 */
final class ShellCapability {
  private static final int BYTES = 32;

  private final SecureRandom random;

  private String token;

  private boolean claimable;

  private boolean claimed;

  /**
   * @param random the source of each page load's token
   */
  ShellCapability(SecureRandom random) {
    this.random = random;
  }

  /**
   * A main-frame page started: mints its token, claimable only when it is the app page.
   *
   * @param url the page's url; may be null
   * @param port the port the asset server listens on
   */
  synchronized void pageStarted(String url, int port) {
    byte[] bytes = new byte[BYTES];
    random.nextBytes(bytes);
    StringBuilder hex = new StringBuilder(BYTES * 2);
    for (byte b : bytes) {
      hex.append(Character.forDigit((b >> 4) & 0xf, 16)).append(Character.forDigit(b & 0xf, 16));
    }
    token = hex.toString();
    claimable = ShellPolicy.isAppPage(url, port);
    claimed = false;
  }

  /**
   * Hands the token to its first caller after an app page started.
   *
   * @return the token, or null for any later call or any other page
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
   * @return whether it is this page load's claimed token
   */
  synchronized boolean admits(String presented) {
    if (!claimed || presented == null || token == null) {
      return false;
    }
    return MessageDigest.isEqual(
        token.getBytes(StandardCharsets.US_ASCII), presented.getBytes(StandardCharsets.US_ASCII));
  }
}
