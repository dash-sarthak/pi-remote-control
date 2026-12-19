package dev.pirc.shell;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("the system bar insets handed to the page")
class ShellInsetsTest {
  @Test
  @DisplayName("converts device pixels to css pixels")
  void converts_to_css_pixels() {
    assertArrayEquals(new int[] {24, 16}, ShellInsets.cssInsets(66, 44, 2.75f));
  }

  @Test
  @DisplayName("pads only the keyboard part above the navigation bar")
  void padding_leaves_the_bar_to_the_page() {
    assertEquals(756, ShellInsets.keyboardPadding(800, 44));
  }

  @Test
  @DisplayName("pads nothing until the keyboard rises past the navigation bar")
  void padding_starts_at_the_bar() {
    assertEquals(0, ShellInsets.keyboardPadding(44, 44));
    assertEquals(0, ShellInsets.keyboardPadding(10, 44));
    assertEquals(0, ShellInsets.keyboardPadding(0, 44));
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
