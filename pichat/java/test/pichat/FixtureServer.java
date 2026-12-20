package pichat;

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
import java.util.concurrent.CompletableFuture;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;

/** A one-request https server holding the fixture identity in {@code fixtures/identity}. */
final class FixtureServer implements AutoCloseable {
  static final Path IDENTITY = Path.of("fixtures", "identity");

  private final SSLServerSocket socket;

  /** The head of the one request served; completes empty when the handshake was refused. */
  final CompletableFuture<String> request = new CompletableFuture<>();

  FixtureServer() throws Exception {
    KeyStore store = KeyStore.getInstance("PKCS12");
    store.load(null, null);
    char[] pass = "fixture".toCharArray();
    store.setKeyEntry("pi-serve", key(), pass, new Certificate[] {cert()});
    KeyManagerFactory keys = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
    keys.init(store, pass);
    SSLContext context = SSLContext.getInstance("TLS");
    context.init(keys.getKeyManagers(), null, null);
    socket = (SSLServerSocket) context.getServerSocketFactory().createServerSocket(0);
    Thread answer = new Thread(this::answerOne);
    answer.setDaemon(true);
    answer.start();
  }

  /**
   * @return the url of this server's root
   */
  String url() {
    return "https://127.0.0.1:" + socket.getLocalPort() + "/";
  }

  static String pin() throws IOException {
    return Files.readString(IDENTITY.resolve("pin.txt")).trim();
  }

  static X509Certificate cert() throws Exception {
    try (InputStream in = Files.newInputStream(IDENTITY.resolve("cert.pem"))) {
      return (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(in);
    }
  }

  private static PrivateKey key() throws Exception {
    String pem =
        Files.readString(IDENTITY.resolve("key.pem")).replaceAll("-----[A-Z ]+-----|\\s", "");
    byte[] der = Base64.getDecoder().decode(pem);
    return KeyFactory.getInstance("EC").generatePrivate(new PKCS8EncodedKeySpec(der));
  }

  private void answerOne() {
    try (SSLSocket client = (SSLSocket) socket.accept()) {
      byte[] buffer = new byte[8192];
      int read = client.getInputStream().read(buffer);
      request.complete(read <= 0 ? "" : new String(buffer, 0, read, StandardCharsets.US_ASCII));
      OutputStream out = client.getOutputStream();
      out.write(
          "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"
              .getBytes(StandardCharsets.US_ASCII));
      out.flush();
    } catch (IOException e) {
      request.complete("");
    }
  }

  @Override
  public void close() throws IOException {
    socket.close();
  }
}
