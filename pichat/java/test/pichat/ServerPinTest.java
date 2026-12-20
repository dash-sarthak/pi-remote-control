package pichat;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import javax.net.ssl.HttpsURLConnection;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

class ServerPinTest {
  private static final String OTHER = Base64.getEncoder().encodeToString(new byte[32]);

  @Test
  @DisplayName("computes the same pin as pi-serve for its certificate")
  void computes_the_same_pin_as_pi_serve() throws Exception {
    assertEquals(FixtureServer.pin(), ServerPin.of(FixtureServer.cert().getPublicKey()));
  }

  @Test
  @DisplayName("trusts a certificate whose public key matches the pin")
  void trusts_a_matching_certificate() throws Exception {
    assertTrue(ServerPin.matches(FixtureServer.cert(), FixtureServer.pin()));
  }

  @Test
  @DisplayName("refuses a certificate whose public key does not match the pin")
  void refuses_a_different_certificate() throws Exception {
    assertFalse(ServerPin.matches(FixtureServer.cert(), OTHER));
  }

  @Test
  @DisplayName("refuses everything when there is no certificate or no pin")
  void refuses_without_certificate_or_pin() throws Exception {
    assertFalse(ServerPin.matches(null, FixtureServer.pin()));
    assertFalse(ServerPin.matches(FixtureServer.cert(), null));
  }

  @Test
  @DisplayName("reads a pin built into the app, ignoring surrounding whitespace")
  void reads_a_built_in_pin() throws Exception {
    String raw = "  " + FixtureServer.pin() + "\n";
    assertEquals(
        FixtureServer.pin(),
        ServerPin.read(new ByteArrayInputStream(raw.getBytes(StandardCharsets.US_ASCII))));
  }

  @Test
  @DisplayName("reads nothing from a built-in pin that is not a base64 sha-256")
  void reads_nothing_from_a_malformed_pin() {
    assertNull(ServerPin.read(new ByteArrayInputStream("not-a-pin".getBytes())));
    assertNull(ServerPin.read(new ByteArrayInputStream("AAAA".getBytes())));
    assertNull(ServerPin.read(null));
  }

  @Test
  @DisplayName("connects over https to the server that holds the pinned key")
  void connects_to_the_pinned_server() throws Exception {
    try (FixtureServer server = new FixtureServer()) {
      HttpsURLConnection connection = ServerPin.open(server.url(), FixtureServer.pin());
      assertEquals(200, connection.getResponseCode());
      connection.disconnect();
    }
  }

  @Test
  @DisplayName("refuses to talk to a server that cannot prove it holds the pinned key")
  void refuses_an_unpinned_server() throws Exception {
    try (FixtureServer server = new FixtureServer()) {
      HttpsURLConnection connection = ServerPin.open(server.url(), OTHER);
      assertThrows(IOException.class, connection::getResponseCode);
    }
  }

  @Test
  @DisplayName("refuses to open a plain http connection")
  void refuses_plain_http() {
    assertThrows(IOException.class, () -> ServerPin.open("http://127.0.0.1:7777/", "x"));
  }
}
