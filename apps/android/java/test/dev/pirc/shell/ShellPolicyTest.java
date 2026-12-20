package dev.pirc.shell;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("the shell's page policy")
class ShellPolicyTest {
  @Test
  @DisplayName("lets the page consume Back only when it says it closed something")
  void page_consumes_back_only_on_true() {
    assertTrue(ShellPolicy.pageHandledBack("true"));
    assertFalse(ShellPolicy.pageHandledBack("false"));
    assertFalse(ShellPolicy.pageHandledBack("null"));
    assertFalse(ShellPolicy.pageHandledBack(null));
  }

  @Test
  @DisplayName("knows the app page: the asset server's root, over loopback http, on its port")
  void knows_the_app_page() {
    assertTrue(ShellPolicy.isAppPage("http://127.0.0.1:7877/", 7877));
    assertTrue(ShellPolicy.isAppPage("http://127.0.0.1:7877/?again=1", 7877));
    assertFalse(ShellPolicy.isAppPage("http://127.0.0.1:7877/index.html", 7877));
    assertFalse(ShellPolicy.isAppPage("http://127.0.0.1:7877/", 41000));
    assertFalse(ShellPolicy.isAppPage("not a url at all", 7877));
    assertFalse(ShellPolicy.isAppPage(null, 7877));
  }
}
