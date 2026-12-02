package pitalk;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("the custom tab launch extras")
class CustomTabTest {
  @Test
  @DisplayName("names the session extra exactly as the Custom Tabs protocol requires")
  void session_extra_matches_the_protocol() {
    assertEquals("android.support.customtabs.extra.SESSION", CustomTab.SESSION);
  }

  @Test
  @DisplayName("names the toolbar color extra exactly as the Custom Tabs protocol requires")
  void toolbar_color_extra_matches_the_protocol() {
    assertEquals("android.support.customtabs.extra.TOOLBAR_COLOR", CustomTab.TOOLBAR_COLOR);
  }

  @Test
  @DisplayName("keeps the two extras distinct")
  void extras_are_distinct() {
    assertNotEquals(CustomTab.SESSION, CustomTab.TOOLBAR_COLOR);
  }
}
