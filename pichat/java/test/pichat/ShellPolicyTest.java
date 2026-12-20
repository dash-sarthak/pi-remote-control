package pichat;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("the shell navigation policy")
class ShellPolicyTest {
  @Test
  @DisplayName("points the shell at pi-serve on loopback, over https")
  void home_is_loopback_pi_serve() {
    assertEquals("https://127.0.0.1:7777/", ShellPolicy.HOME);
  }

  @Test
  @DisplayName("keeps pi-serve pages inside the shell")
  void pi_serve_stays_in_shell() {
    assertTrue(ShellPolicy.staysInShell("https://127.0.0.1:7777/"));
    assertTrue(ShellPolicy.staysInShell("https://127.0.0.1:7777/api/sessions?cwd=%2F"));
  }

  @Test
  @DisplayName("hands every other destination to the system")
  void other_destinations_leave_the_shell() {
    assertFalse(ShellPolicy.staysInShell("https://example.com/"));
    assertFalse(ShellPolicy.staysInShell("http://127.0.0.1:7777/"));
    assertFalse(ShellPolicy.staysInShell("https://127.0.0.1:8080/"));
    assertFalse(ShellPolicy.staysInShell("https://localhost:7777/"));
    assertFalse(ShellPolicy.staysInShell("https://127.0.0.1.evil.example:7777/"));
    assertFalse(ShellPolicy.staysInShell("mailto:someone@example.com"));
  }

  @Test
  @DisplayName("treats malformed urls as leaving the shell")
  void malformed_urls_leave_the_shell() {
    assertFalse(ShellPolicy.staysInShell("https://127.0.0.1:7777/ bad path"));
    assertFalse(ShellPolicy.staysInShell(""));
  }

  @Test
  @DisplayName("lets the page consume Back only when it says it closed something")
  void page_consumes_back_only_on_true() {
    assertTrue(ShellPolicy.pageHandledBack("true"));
    assertFalse(ShellPolicy.pageHandledBack("false"));
    assertFalse(ShellPolicy.pageHandledBack("null"));
    assertFalse(ShellPolicy.pageHandledBack(null));
  }
}
