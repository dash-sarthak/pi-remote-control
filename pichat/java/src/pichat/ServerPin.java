package pichat;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.URLConnection;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.PublicKey;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Base64;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * pi-serve's identity as the app knows it: the base64 sha-256 of its certificate's public key,
 * built into the APK by tools/build-apk.sh (asset {@code server-pin}, from src/identity-cli.mjs).
 * The shell trusts a server only when its TLS certificate carries that key; the TLS handshake
 * proves the server holds the matching private key.
 */
final class ServerPin {
  /** The APK asset that carries the pin. */
  static final String ASSET = "server-pin";

  private static final int SHA256_BYTES = 32;

  private ServerPin() {}

  /**
   * @param key a certificate's public key
   * @return its pin: base64 of the sha-256 of its DER SubjectPublicKeyInfo
   */
  static String of(PublicKey key) {
    return Base64.getEncoder().encodeToString(sha256(key.getEncoded()));
  }

  /**
   * @param cert the certificate a server presented; may be null
   * @param pin the pin the app was built with; may be null
   * @return true only when both are present and the certificate's public key has this pin; the
   *     comparison takes the same time wherever the bytes differ
   */
  static boolean matches(X509Certificate cert, String pin) {
    if (cert == null || pin == null) {
      return false;
    }
    try {
      byte[] expected = Base64.getDecoder().decode(pin);
      return MessageDigest.isEqual(expected, sha256(cert.getPublicKey().getEncoded()));
    } catch (IllegalArgumentException e) {
      return false;
    }
  }

  /**
   * @param in the built-in pin asset; may be null
   * @return the pin it holds with surrounding whitespace trimmed, or null when it is missing,
   *     unreadable or not the base64 of 32 bytes — the shell then trusts no server
   */
  static String read(InputStream in) {
    if (in == null) {
      return null;
    }
    try (InputStream pinned = in) {
      String pin = new String(pinned.readAllBytes(), StandardCharsets.US_ASCII).trim();
      return Base64.getDecoder().decode(pin).length == SHA256_BYTES ? pin : null;
    } catch (IOException | IllegalArgumentException e) {
      return null;
    }
  }

  /**
   * Opens an https connection that completes only with a server holding the pinned key.
   *
   * @param url an https url on pi-serve
   * @param pin the pin the app was built with
   * @return the connection, not yet connected
   * @throws IOException if the url is not https or TLS cannot be set up; the handshake with a
   *     server whose certificate does not match the pin fails with an {@code SSLException} when the
   *     connection is first used
   */
  static HttpsURLConnection open(String url, String pin) throws IOException {
    URLConnection connection = URI.create(url).toURL().openConnection();
    if (!(connection instanceof HttpsURLConnection)) {
      throw new IOException("pi-serve is reached only over https: " + url);
    }
    HttpsURLConnection https = (HttpsURLConnection) connection;
    try {
      SSLContext context = SSLContext.getInstance("TLS");
      context.init(null, new TrustManager[] {new PinnedTrust(pin)}, null);
      https.setSSLSocketFactory(context.getSocketFactory());
    } catch (GeneralSecurityException e) {
      throw new IOException("TLS is unavailable", e);
    }
    return https;
  }

  private static byte[] sha256(byte[] bytes) {
    try {
      return MessageDigest.getInstance("SHA-256").digest(bytes);
    } catch (NoSuchAlgorithmException e) {
      throw new IllegalStateException("every Java platform has SHA-256", e);
    }
  }

  /** Trusts exactly one server key, whoever signed the certificate around it. */
  private static final class PinnedTrust implements X509TrustManager {
    private final String pin;

    PinnedTrust(String pin) {
      this.pin = pin;
    }

    @Override
    public void checkServerTrusted(X509Certificate[] chain, String authType)
        throws CertificateException {
      if (chain == null || chain.length == 0 || !matches(chain[0], pin)) {
        throw new CertificateException(
            "the server is not pi-serve: its key does not match the pin");
      }
    }

    @Override
    public void checkClientTrusted(X509Certificate[] chain, String authType)
        throws CertificateException {
      throw new CertificateException("the shell is never a TLS server");
    }

    @Override
    public X509Certificate[] getAcceptedIssuers() {
      return new X509Certificate[0];
    }
  }
}
