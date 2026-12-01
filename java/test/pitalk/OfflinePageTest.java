package pitalk;

import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("the offline page")
class OfflinePageTest {
  private final String html = OfflinePage.html();

  @Test
  @DisplayName("retries pi-serve on its own every two seconds")
  void retries_pi_serve() {
    assertTrue(
        html.contains("<meta http-equiv=\"refresh\" content=\"2;url=" + ShellPolicy.HOME + "\">"));
  }

  @Test
  @DisplayName("tells the user how to start pi-serve")
  void explains_how_to_start_the_server() {
    assertTrue(html.contains("just serve"));
  }

  @Test
  @DisplayName("matches the app background so the shell never flashes white")
  void matches_app_background() {
    assertTrue(html.contains("background:" + OfflinePage.BACKGROUND));
    assertTrue(OfflinePage.BACKGROUND.equals("#09090b"));
  }
}
