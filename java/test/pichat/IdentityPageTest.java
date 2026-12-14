package pichat;

import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("the identity page")
class IdentityPageTest {
  private final String html = IdentityPage.html();

  @Test
  @DisplayName("says the server could not prove it is pi-serve and that the app refused it")
  void explains_the_refusal() {
    assertTrue(html.contains("could not prove it is your pi-serve"));
    assertTrue(html.contains("PiChat refused to connect"));
  }

  @Test
  @DisplayName("tells how to fix a changed key: rebuild and reinstall the app")
  void explains_a_changed_key() {
    assertTrue(html.contains("~/.pichat/identity"));
    assertTrue(html.contains("just apk"));
  }

  @Test
  @DisplayName("checks pi-serve again on its own every five seconds")
  void retries_pi_serve() {
    assertTrue(
        html.contains("<meta http-equiv=\"refresh\" content=\"5;url=" + ShellPolicy.HOME + "\">"));
  }

  @Test
  @DisplayName("matches the app background so the shell never flashes white")
  void matches_app_background() {
    assertTrue(html.contains("background:" + OfflinePage.BACKGROUND));
  }
}
