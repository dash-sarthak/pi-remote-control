package dev.pirc.shell;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("the keyboard height the shell pads for")
class KeyboardHeightTest {
  @Test
  @DisplayName("uses the reported height on the keyboard's first opening")
  void first_opening_uses_the_report() {
    KeyboardHeight keyboard = new KeyboardHeight();
    keyboard.slideStarted();
    assertEquals(944, keyboard.height(944, true));
  }

  @Test
  @DisplayName("while re-opening, keeps the last settled height, not the oversized first report")
  void reopening_keeps_the_settled_height() {
    KeyboardHeight keyboard = new KeyboardHeight();
    keyboard.slideStarted();
    keyboard.height(944, true);
    keyboard.slideEnded(944, true);
    keyboard.slideStarted();
    assertEquals(0, keyboard.height(0, false));
    keyboard.slideEnded(0, false);
    keyboard.slideStarted();
    assertEquals(944, keyboard.height(1040, true));
  }

  @Test
  @DisplayName("takes the corrected height the keyboard reports after its slide")
  void after_the_slide_takes_the_report() {
    KeyboardHeight keyboard = new KeyboardHeight();
    keyboard.slideStarted();
    keyboard.slideEnded(1040, true);
    assertEquals(944, keyboard.height(944, true));
    keyboard.slideStarted();
    assertEquals(944, keyboard.height(1040, true));
  }

  @Test
  @DisplayName("follows a change while the keyboard stays open, like the emoji panel")
  void open_keyboard_change_is_followed() {
    KeyboardHeight keyboard = new KeyboardHeight();
    keyboard.slideStarted();
    keyboard.slideEnded(944, true);
    assertEquals(1100, keyboard.height(1100, true));
    keyboard.slideStarted();
    assertEquals(1100, keyboard.height(1300, true));
  }

  @Test
  @DisplayName("is zero while the keyboard is hidden")
  void hidden_is_zero() {
    KeyboardHeight keyboard = new KeyboardHeight();
    keyboard.slideStarted();
    keyboard.slideEnded(944, true);
    keyboard.slideStarted();
    assertEquals(0, keyboard.height(0, false));
  }
}
