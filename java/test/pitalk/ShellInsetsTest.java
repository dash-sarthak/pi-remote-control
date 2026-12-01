package pitalk;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("the system bar insets handed to the page")
class ShellInsetsTest {
  @Test
  @DisplayName("converts device pixels to css pixels")
  void converts_to_css_pixels() {
    assertArrayEquals(new int[] {24, 16}, ShellInsets.cssInsets(66, 44, 0, 2.75f));
  }

  @Test
  @DisplayName("drops the bottom inset while the keyboard covers the navigation bar")
  void keyboard_replaces_bottom_inset() {
    assertArrayEquals(new int[] {24, 0}, ShellInsets.cssInsets(66, 44, 800, 2.75f));
  }

  @Test
  @DisplayName("blends the bottom inset away while the keyboard rises past the navigation bar")
  void keyboard_rising_blends_bottom_inset() {
    assertArrayEquals(new int[] {24, 8}, ShellInsets.cssInsets(66, 44, 22, 2.75f));
  }

  @Test
  @DisplayName("sets both insets as css variables on the document root")
  void script_sets_css_variables() {
    assertEquals(
        "document.documentElement.style.setProperty('--shell-inset-top','24px');"
            + "document.documentElement.style.setProperty('--shell-inset-bottom','16px');",
        ShellInsets.script(new int[] {24, 16}));
  }
}
