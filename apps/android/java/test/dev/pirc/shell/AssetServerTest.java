package dev.pirc.shell;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;

/** Real-socket specs for the shell's loopback asset server. */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
@DisplayName("the shell's asset server")
class AssetServerTest {
  private AssetServer server;
  private HttpClient client;
  private String base;

  @BeforeAll
  void startServerOnAnEphemeralPort() throws Exception {
    Path root = Files.createTempDirectory("assets");
    Files.writeString(root.resolve("index.html"), "<!doctype html><title>ok</title>");
    Files.createDirectories(root.resolve("pirc/client"));
    Files.writeString(root.resolve("pirc/client/index.js"), "export const x = 1;");
    Files.createDirectories(root.resolve("styles/themes"));
    Files.writeString(root.resolve("styles/app.css"), "body { color: #111 }");
    Files.writeString(root.resolve("styles/themes/oxocarbon.css"), ":root {}");
    Files.createDirectories(root.resolve("vendor/fonts"));
    Files.writeString(root.resolve("vendor/fonts/inter.woff2"), "woff2");
    Files.writeString(root.resolve("icon.svg"), "<svg/>");
    Files.writeString(root.resolve("secret.txt"), "outside");

    server = new AssetServer(root.toFile());
    server.start();
    base = "http://127.0.0.1:" + server.getPort();
    client = HttpClient.newHttpClient();
  }

  @AfterAll
  void stopServer() throws Exception {
    server.stop();
  }

  private HttpResponse<String> get(String path) throws Exception {
    return client.send(
        HttpRequest.newBuilder(URI.create(base + path)).GET().build(),
        HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
  }

  @Test
  @DisplayName("serves index.html at the root as html")
  void serves_the_root_page() throws Exception {
    HttpResponse<String> response = get("/");
    assertEquals(200, response.statusCode());
    assertEquals("text/html; charset=utf-8", response.headers().firstValue("Content-Type").get());
    assertTrue(response.body().contains("<title>ok</title>"));
  }

  @Test
  @DisplayName("serves javascript modules with the javascript mime")
  void serves_javascript() throws Exception {
    HttpResponse<String> response = get("/pirc/client/index.js");
    assertEquals(200, response.statusCode());
    assertEquals(
        "text/javascript; charset=utf-8", response.headers().firstValue("Content-Type").get());
  }

  @Test
  @DisplayName("serves css, themes, fonts and images with their mimes")
  void serves_static_kinds() throws Exception {
    assertEquals(
        "text/css; charset=utf-8",
        get("/styles/app.css").headers().firstValue("Content-Type").get());
    assertEquals(
        "text/css; charset=utf-8",
        get("/styles/themes/oxocarbon.css").headers().firstValue("Content-Type").get());
    assertEquals(
        "font/woff2", get("/vendor/fonts/inter.woff2").headers().firstValue("Content-Type").get());
    assertEquals(
        "image/svg+xml; charset=utf-8",
        get("/icon.svg").headers().firstValue("Content-Type").get());
  }

  @Test
  @DisplayName("answers 404 for a missing file")
  void misses_files() throws Exception {
    assertEquals(404, get("/nope.js").statusCode());
  }

  @Test
  @DisplayName("refuses to climb out of the asset root")
  void refuses_traversal() throws Exception {
    assertEquals(403, get("/../secret.txt").statusCode());
    assertEquals(403, get("/pirc/../../secret.txt").statusCode());
    assertEquals(403, get("/..%2Fsecret.txt").statusCode());
  }

  @Test
  @DisplayName("answers 405 for anything but GET")
  void refuses_non_get() throws Exception {
    HttpResponse<String> response =
        client.send(
            HttpRequest.newBuilder(URI.create(base + "/")).POST(HttpRequest.BodyPublishers.noBody())
                .build(),
            HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
    assertEquals(405, response.statusCode());
  }

  @Test
  @DisplayName("prefers the fixed port and falls back beside it, so two servers never collide")
  void prefers_the_fixed_port() throws Exception {
    AssetServer first = new AssetServer(server.root);
    AssetServer second = new AssetServer(server.root);
    first.start();
    second.start();
    assertTrue(first.getPort() != -1 && second.getPort() != -1);
    assertTrue(first.getPort() != second.getPort());
    first.stop();
    second.stop();
  }
}
