package pichat;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyFactory;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.cert.Certificate;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.security.spec.PKCS8EncodedKeySpec;
import java.util.Base64;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

class ServerPinTest {
  private static final Path IDENTITY = Path.of("fixtures", "identity");

  private static String fixturePin() throws IOException {
    return Files.readString(IDENTITY.resolve("pin.txt")).trim();
  }

  private static X509Certificate fixtureCert() throws Exception {
    try (InputStream in = Files.newInputStream(IDENTITY.resolve("cert.pem"))) {
      return (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(in);
    }
  }

  private static PrivateKey fixtureKey() throws Exception {
    String pem =
        Files.readString(IDENTITY.resolve("key.pem")).replaceAll("-----[A-Z ]+-----|\\s", "");
    byte[] der = Base64.getDecoder().decode(pem);
    return KeyFactory.getInstance("EC").generatePrivate(new PKCS8EncodedKeySpec(der));
  }

  /** A one-request https server holding the fixture identity; answers {@code ok}. */
  private static SSLServerSocket fixtureServer() throws Exception {
    KeyStore store = KeyStore.getInstance("PKCS12");
    store.load(null, null);
    char[] pass = "fixture".toCharArray();
    store.setKeyEntry("pi-serve", fixtureKey(), pass, new Certificate[] {fixtureCert()});
    KeyManagerFactory keys = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
    keys.init(store, pass);
    SSLContext context = SSLContext.getInstance("TLS");
    context.init(keys.getKeyManagers(), null, null);
    SSLServerSocket server =
        (SSLServerSocket) context.getServerSocketFactory().createServerSocket(0);
    Thread answer =
        new Thread(
            () -> {
              try (SSLSocket socket = (SSLSocket) server.accept()) {
                socket.getInputStream().read(new byte[4096]);
                OutputStream out = socket.getOutputStream();
                out.write(
                    "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"
                        .getBytes(StandardCharsets.US_ASCII));
                out.flush();
              } catch (IOException e) {
                // A refused handshake ends the connection here; the client asserts on it.
              }
            });
    answer.setDaemon(true);
    answer.start();
    return server;
  }

  @Test
  @DisplayName("computes the same pin as pi-serve for its certificate")
  void computes_the_same_pin_as_pi_serve() throws Exception {
    assertEquals(fixturePin(), ServerPin.of(fixtureCert().getPublicKey()));
  }

  @Test
  @DisplayName("trusts a certificate whose public key matches the pin")
  void trusts_a_matching_certificate() throws Exception {
    assertTrue(ServerPin.matches(fixtureCert(), fixturePin()));
  }

  @Test
  @DisplayName("refuses a certificate whose public key does not match the pin")
  void refuses_a_different_certificate() throws Exception {
    String other = Base64.getEncoder().encodeToString(new byte[32]);
    assertFalse(ServerPin.matches(fixtureCert(), other));
  }

  @Test
  @DisplayName("refuses everything when there is no certificate or no pin")
  void refuses_without_certificate_or_pin() throws Exception {
    assertFalse(ServerPin.matches(null, fixturePin()));
    assertFalse(ServerPin.matches(fixtureCert(), null));
  }

  @Test
  @DisplayName("reads a pin built into the app, ignoring surrounding whitespace")
  void reads_a_built_in_pin() throws Exception {
    String raw = "  " + fixturePin() + "\n";
    assertEquals(
        fixturePin(),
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
    try (SSLServerSocket server = fixtureServer()) {
      HttpsURLConnection connection =
          ServerPin.open("https://127.0.0.1:" + server.getLocalPort() + "/", fixturePin());
      assertEquals(200, connection.getResponseCode());
      connection.disconnect();
    }
  }

  @Test
  @DisplayName("refuses to talk to a server that cannot prove it holds the pinned key")
  void refuses_an_unpinned_server() throws Exception {
    String other = Base64.getEncoder().encodeToString(new byte[32]);
    try (SSLServerSocket server = fixtureServer()) {
      HttpsURLConnection connection =
          ServerPin.open("https://127.0.0.1:" + server.getLocalPort() + "/", other);
      assertThrows(IOException.class, connection::getResponseCode);
    }
  }

  @Test
  @DisplayName("refuses to open a plain http connection")
  void refuses_plain_http() {
    assertThrows(IOException.class, () -> ServerPin.open("http://127.0.0.1:7777/", "x"));
  }
}
