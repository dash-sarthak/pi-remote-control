package pichat;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.regex.Pattern;

/**
 * The secret this app proves itself to pi-serve with: 32 random bytes as hex, kept in the app's
 * private storage (no other app, and nothing in Termux, can read it). The WebView sends it as an
 * HttpOnly cookie, native requests as a bearer header (see {@link PiServeLink}); pi-serve answers
 * only secrets paired with a notified code (src/pairing.mjs).
 */
final class ClientSecret {
  /** The file in the app's private storage that holds the secret. */
  static final String FILE = "client-secret";

  private static final Pattern SECRET = Pattern.compile("[0-9a-f]{64}");

  private static final int BYTES = 32;

  private ClientSecret() {}

  /**
   * @param random the source of randomness
   * @return a fresh secret
   */
  static String create(SecureRandom random) {
    byte[] bytes = new byte[BYTES];
    random.nextBytes(bytes);
    StringBuilder hex = new StringBuilder(BYTES * 2);
    for (byte b : bytes) {
      hex.append(Character.forDigit((b >> 4) & 0xf, 16)).append(Character.forDigit(b & 0xf, 16));
    }
    return hex.toString();
  }

  /**
   * @param in the stored secret; may be null
   * @return the secret, trimmed, or null when it is missing, unreadable or malformed
   */
  static String read(InputStream in) {
    if (in == null) {
      return null;
    }
    try (InputStream stored = in) {
      String secret = new String(stored.readAllBytes(), StandardCharsets.US_ASCII).trim();
      return SECRET.matcher(secret).matches() ? secret : null;
    } catch (IOException e) {
      return null;
    }
  }

  /**
   * @param secret the app's secret
   * @return the cookie the WebView sends pi-serve: https only, unreadable by page scripts, never
   *     sent from another site, kept ten years
   */
  static String cookie(String secret) {
    return "pichat_client="
        + secret
        + "; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=315360000";
  }
}
