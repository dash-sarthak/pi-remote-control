package dev.pirc.shell;

import java.io.BufferedReader;
import java.io.File;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketException;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/**
 * Serves the shell's UI files over loopback HTTP, so the WebView gets a real origin and the
 * ported PiChat UI runs as plain ES modules (`file://` would block module scripts). Binds
 * 127.0.0.1 only; the UI carries no secrets, so another local app reading it is harmless. The
 * pairing secret never passes through here — it rides the bridge WebSocket (see
 * {@link MainActivity.Bridge}).
 */
public final class AssetServer {
  private static final Map<String, String> MIME = mimeTypes();

  /**
   * The port bound when free, so the page's origin — and its localStorage — stays stable
   * across launches; anything that holds it pushes the server to an ephemeral port, which
   * still serves but starts a fresh origin.
   */
  static final int PREFERRED_PORT = 7877;

  final File root;
  private ServerSocket socket;

  /**
   * @param root the directory to serve; created by the shell from the APK's assets
   */
  public AssetServer(File root) {
    this.root = root;
  }

  /**
   * Binds {@link #PREFERRED_PORT} on 127.0.0.1 when it is free, else an ephemeral port, and
   * starts serving until {@link #stop()}.
   *
   * @throws IOException when neither port can be opened
   */
  public synchronized void start() throws IOException {
    ServerSocket server;
    try {
      server = new ServerSocket(PREFERRED_PORT, 64, InetAddress.getByName("127.0.0.1"));
    } catch (IOException taken) {
      server = new ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"));
    }
    socket = server;
    Thread loop =
        new Thread(
            () -> {
              while (!socket.isClosed()) {
                try {
                  handle(socket.accept());
                } catch (SocketException closed) {
                  return; // stop() closed the accept socket; that is the loop's normal end
                } catch (IOException e) {
                  // One bad connection must not end the server; drop it and keep serving.
                }
              }
            },
            "asset-server");
    loop.setDaemon(true);
    loop.start();
  }

  /** @return the port bound by {@link #start()}, or {@code -1} before it */
  public synchronized int getPort() {
    if (socket == null) {
      return -1;
    }
    return socket.getLocalPort();
  }

  /** Stops serving; pending connections are closed. */
  public synchronized void stop() throws IOException {
    if (socket != null) {
      socket.close();
    }
  }

  /**
   * Answers one connection, then closes it. Requests arrive one at a time: the UI is a handful
   * of small local files, where serial serving is simpler and fast enough.
   *
   * @param connection the accepted socket
   */
  private void handle(Socket connection) {
    try (connection) {
      connection.setSoTimeout(5_000);
      BufferedReader in =
          new BufferedReader(
              new InputStreamReader(connection.getInputStream(), StandardCharsets.US_ASCII));
      String requestLine = in.readLine();
      while (!in.readLine().isEmpty() && in.ready()) {
        // Drain the headers; only the request line decides the answer.
      }
      if (requestLine == null) {
        return;
      }
      String[] parts = requestLine.split(" ");
      if (parts.length < 2) {
        answer(connection, 400, "text/plain; charset=utf-8", "bad request".getBytes());
        return;
      }
      if (!"GET".equals(parts[0])) {
        answer(connection, 405, "text/plain; charset=utf-8", "GET only".getBytes());
        return;
      }
      serve(connection, parts[1]);
    } catch (IOException dropped) {
      // The peer vanished mid-request; nothing to answer to.
    }
  }

  /**
   * Resolves and serves one GET target.
   *
   * @param connection the socket to answer on
   * @param target the request target, `path?query`
   * @throws IOException when writing the answer fails
   */
  private void serve(Socket connection, String target) throws IOException {
    String path = target.split("\\?")[0];
    String decoded = URLDecoder.decode(path, StandardCharsets.UTF_8);
    if (decoded.contains("..")) {
      answer(connection, 403, "text/plain; charset=utf-8", "forbidden".getBytes());
      return;
    }
    File file = new File(root, decoded.equals("/") ? "index.html" : decoded.substring(1));
    if (!file.getCanonicalPath().startsWith(root.getCanonicalPath() + File.separator)
        && !file.getCanonicalPath().equals(new File(root.getCanonicalPath(), "index.html")
            .getCanonicalPath())) {
      answer(connection, 403, "text/plain; charset=utf-8", "forbidden".getBytes());
      return;
    }
    if (!file.isFile()) {
      answer(connection, 404, "text/plain; charset=utf-8", "not found".getBytes());
      return;
    }
    byte[] body = java.nio.file.Files.readAllBytes(file.toPath());
    answer(connection, 200, mimeOf(file.getName()), body);
  }

  /**
   * Writes one HTTP/1.1 answer and closes the connection.
   *
   * @param connection the socket to answer on
   * @param status the HTTP status code
   * @param contentType the `Content-Type` header value
   * @param body the answer body
   * @throws IOException when writing fails
   */
  private static void answer(Socket connection, int status, String contentType, byte[] body)
      throws IOException {
    String head =
        "HTTP/1.1 "
            + status
            + " \r\nContent-Type: "
            + contentType
            + "\r\nContent-Length: "
            + body.length
            + "\r\nConnection: close\r\n\r\n";
    connection.getOutputStream().write(head.getBytes(StandardCharsets.US_ASCII));
    connection.getOutputStream().write(body);
  }

  /**
   * @param name a file name
   * @return its `Content-Type`; text kinds declare UTF-8, unknown kinds stay opaque
   */
  private static String mimeOf(String name) {
    int dot = name.lastIndexOf('.');
    String extension = dot == -1 ? "" : name.substring(dot + 1).toLowerCase();
    String mime = MIME.getOrDefault(extension, "application/octet-stream");
    return mime.startsWith("text/") || mime.equals("image/svg+xml")
        ? mime + "; charset=utf-8"
        : mime;
  }

  /** @return the file extensions the shell's UI uses, mapped to their `Content-Type` */
  private static Map<String, String> mimeTypes() {
    Map<String, String> mime = new HashMap<>();
    mime.put("html", "text/html");
    mime.put("js", "text/javascript");
    mime.put("mjs", "text/javascript");
    mime.put("css", "text/css");
    mime.put("json", "application/json");
    mime.put("svg", "image/svg+xml");
    mime.put("png", "image/png");
    mime.put("jpg", "image/jpeg");
    mime.put("ico", "image/x-icon");
    mime.put("woff2", "font/woff2");
    mime.put("woff", "font/woff");
    mime.put("ttf", "font/ttf");
    return mime;
  }
}
