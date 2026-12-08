package pichat;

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
  @DisplayName("says the supervisor restarts the server and how to start it now")
  void explains_the_supervisor_and_manual_start() {
    assertTrue(html.contains("supervisor"));
    assertTrue(html.contains("just restart"));
  }

  @Test
  @DisplayName("matches the app background so the shell never flashes white")
  void matches_app_background() {
    assertTrue(html.contains("background:" + OfflinePage.BACKGROUND));
    assertTrue(OfflinePage.BACKGROUND.equals("#161616"));
  }
}
