package dev.pirc.shell;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("the phone's pairing secret")
class PairingSecretTest {
  private static final String SECRET = "a".repeat(64);

  @Test
  @DisplayName("is well formed only as 64 lowercase hex characters")
  void is_well_formed_hex() {
    assertTrue(PairingSecret.wellFormed(SECRET));
    assertTrue(PairingSecret.wellFormed("0123456789abcdef".repeat(4)));
    assertFalse(PairingSecret.wellFormed("A".repeat(64)));
    assertFalse(PairingSecret.wellFormed("a".repeat(63)));
    assertFalse(PairingSecret.wellFormed("a".repeat(65)));
    assertFalse(PairingSecret.wellFormed(""));
    assertFalse(PairingSecret.wellFormed(null));
  }

  @Test
  @DisplayName("reads back a stored secret and nothing malformed")
  void reads_a_stored_secret() {
    assertEquals(SECRET, PairingSecret.read(stream(SECRET + "\n")));
    assertEquals(SECRET, PairingSecret.read(stream(" " + SECRET + "\r\n")));
    assertNull(PairingSecret.read(stream("short")));
    assertNull(PairingSecret.read(stream("A".repeat(64))));
    assertNull(PairingSecret.read(null));
  }

  private static ByteArrayInputStream stream(String text) {
    return new ByteArrayInputStream(text.getBytes(StandardCharsets.US_ASCII));
  }
}
