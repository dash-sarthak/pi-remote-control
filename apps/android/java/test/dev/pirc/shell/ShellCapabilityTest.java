package dev.pirc.shell;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.security.SecureRandom;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** Ported from PiChat's ShellCapabilityTest, on the shell's own origin. */
@DisplayName("the shell bridge's capability")
class ShellCapabilityTest {
  private static final int PORT = 7877;
  private static final String APP = "http://127.0.0.1:" + PORT + "/";

  private final ShellCapability capability = new ShellCapability(new SecureRandom());

  @Test
  @DisplayName("goes to the first caller after the app page starts, and to no one after it")
  void goes_to_the_first_caller_only() {
    capability.pageStarted(APP, PORT);
    String token = capability.claim();
    assertNotNull(token);
    assertTrue(token.matches("[0-9a-f]{64}"));
    assertNull(capability.claim());
  }

  @Test
  @DisplayName("admits only the claimed token")
  void admits_only_the_claimed_token() {
    capability.pageStarted(APP, PORT);
    String token = capability.claim();
    assertTrue(capability.admits(token));
    assertFalse(capability.admits(null));
    assertFalse(capability.admits(""));
    assertFalse(capability.admits("0".repeat(64)));
  }

  @Test
  @DisplayName("admits nothing before the page has claimed it")
  void admits_nothing_unclaimed() {
    assertFalse(capability.admits(null));
    capability.pageStarted(APP, PORT);
    assertFalse(capability.admits(null));
    assertFalse(capability.admits(""));
  }

  @Test
  @DisplayName("is renewed by every new page, so an old page's token stops working")
  void is_renewed_per_page() {
    capability.pageStarted(APP, PORT);
    String first = capability.claim();
    capability.pageStarted(APP + "?again=1", PORT);
    String second = capability.claim();
    assertNotNull(second);
    assertNotEquals(first, second);
    assertFalse(capability.admits(first));
    assertTrue(capability.admits(second));
  }

  @Test
  @DisplayName("is never handed to a page that is not the app: fixtures, other ports, other hosts")
  void is_never_handed_to_other_pages() {
    for (String url :
        new String[] {
          APP + "tools/visual/chat.html",
          APP + "index.html?x",
          "http://127.0.0.1:7878/",
          "https://127.0.0.1:" + PORT + "/",
          "http://localhost:" + PORT + "/",
          "https://example.com/",
          "data:text/html,hi",
          null,
        }) {
      capability.pageStarted(url, PORT);
      assertNull(capability.claim(), String.valueOf(url));
      assertFalse(capability.admits(null));
    }
  }
}
