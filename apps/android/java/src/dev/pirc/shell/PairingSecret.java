package dev.pirc.shell;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.regex.Pattern;

/**
 * The phone's pairing secret: 32 random bytes as hex, which the phone's WebSocket presents as its
 * bearer token (decision 2026-12-18, PLAN.md). The page generates and holds it; the shell stores
 * it at rest under an Android Keystore key ({@link PairingSecretStore}), and only hands it back
 * through the bridge.
 */
final class PairingSecret {
  private static final Pattern FORMAT = Pattern.compile("[0-9a-f]{64}");

  private PairingSecret() {}

  /**
   * @param secret a candidate secret; may be null
   * @return true only for 64 lowercase hex characters
   */
  static boolean wellFormed(String secret) {
    return secret != null && FORMAT.matcher(secret).matches();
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
      return wellFormed(secret) ? secret : null;
    } catch (IOException e) {
      return null;
    }
  }
}
