package pichat;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.HttpsURLConnection;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("the app's secret")
class ClientSecretTest {
  private static final String SECRET = "a".repeat(64);

  @Test
  @DisplayName("is 32 random bytes as lowercase hex, new each time")
  void is_random_hex() {
    SecureRandom random = new SecureRandom();
    String one = ClientSecret.create(random);
    assertTrue(one.matches("[0-9a-f]{64}"));
    assertNotEquals(one, ClientSecret.create(random));
  }

  @Test
  @DisplayName("reads back a stored secret and nothing malformed")
  void reads_a_stored_secret() {
    assertEquals(SECRET, ClientSecret.read(stream(SECRET + "\n")));
    assertNull(ClientSecret.read(stream("short")));
    assertNull(ClientSecret.read(stream("A".repeat(64))));
    assertNull(ClientSecret.read(null));
  }

  @Test
  @DisplayName("rides in a cookie page scripts cannot read, sent only to pi-serve over https")
  void rides_in_a_locked_down_cookie() {
    String cookie = ClientSecret.cookie(SECRET);
    assertTrue(cookie.startsWith("pichat_client=" + SECRET + ";"));
    assertTrue(cookie.contains("; Secure"));
    assertTrue(cookie.contains("; HttpOnly"));
    assertTrue(cookie.contains("; SameSite=Strict"));
    assertTrue(cookie.contains("; Path=/"));
  }

  @Test
  @DisplayName("goes with every native request to the pinned pi-serve as a bearer header")
  void goes_with_native_requests() throws Exception {
    try (FixtureServer server = new FixtureServer()) {
      PiServeLink link = new PiServeLink(FixtureServer.pin(), SECRET);
      HttpsURLConnection connection = link.open(server.url());
      assertEquals(200, connection.getResponseCode());
      connection.disconnect();
      String request = server.request.get(5, TimeUnit.SECONDS);
      assertTrue(request.contains("Authorization: Bearer " + SECRET + "\r\n"), request);
    }
  }

  private static ByteArrayInputStream stream(String text) {
    return new ByteArrayInputStream(text.getBytes(StandardCharsets.US_ASCII));
  }
}
