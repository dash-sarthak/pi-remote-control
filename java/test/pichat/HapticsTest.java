package pichat;

import static org.junit.jupiter.api.Assertions.assertEquals;

import android.view.HapticFeedbackConstants;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("the haptics bridge mapping")
class HapticsTest {
  @Test
  @DisplayName("maps a long press to the system long-press feedback")
  void press_is_long_press() {
    assertEquals(HapticFeedbackConstants.LONG_PRESS, Haptics.feedbackFor("press"));
  }

  @Test
  @DisplayName("maps a confirmation to the system confirm feedback")
  void confirm_is_confirm() {
    assertEquals(HapticFeedbackConstants.CONFIRM, Haptics.feedbackFor("confirm"));
  }

  @Test
  @DisplayName("ignores kinds it does not know")
  void unknown_kinds_are_ignored() {
    assertEquals(Haptics.NONE, Haptics.feedbackFor("explode"));
    assertEquals(Haptics.NONE, Haptics.feedbackFor(null));
  }

  @Test
  @DisplayName("plays its own feedback while the WebView's built-in long-press haptic is off")
  void ignores_the_view_setting() {
    assertEquals(HapticFeedbackConstants.FLAG_IGNORE_VIEW_SETTING, Haptics.FLAGS);
  }

  @Test
  @DisplayName("ticks a selection end past a word like Android's own text handle")
  void word_is_text_handle_move() {
    assertEquals(HapticFeedbackConstants.TEXT_HANDLE_MOVE, Haptics.feedbackFor("word"));
  }

  @Test
  @DisplayName("clicks firmer past a sentence and bumps past a paragraph")
  void sentence_and_paragraph_are_firmer() {
    assertEquals(HapticFeedbackConstants.CONTEXT_CLICK, Haptics.feedbackFor("sentence"));
    assertEquals(HapticFeedbackConstants.VIRTUAL_KEY, Haptics.feedbackFor("paragraph"));
  }
}
