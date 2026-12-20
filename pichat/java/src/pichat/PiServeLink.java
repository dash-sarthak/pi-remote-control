package pichat;

import java.io.IOException;
import javax.net.ssl.HttpsURLConnection;

/**
 * How native code reaches pi-serve: over https to the server holding the pinned key ({@link
 * ServerPin}), carrying the app's secret ({@link ClientSecret}) so pi-serve answers.
 */
final class PiServeLink {
  private final String pin;
  private final String secret;

  /**
   * @param pin pi-serve's pin, built into the app; null trusts no server
   * @param secret the app's secret
   */
  PiServeLink(String pin, String secret) {
    this.pin = pin;
    this.secret = secret;
  }

  /**
   * @param url an https url on pi-serve
   * @return a pinned connection carrying the secret as a bearer header, not yet connected
   * @throws IOException as {@link ServerPin#open} does
   */
  HttpsURLConnection open(String url) throws IOException {
    HttpsURLConnection connection = ServerPin.open(url, pin);
    connection.setRequestProperty("Authorization", "Bearer " + secret);
    return connection;
  }
}
