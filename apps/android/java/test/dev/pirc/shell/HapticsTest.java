package dev.pirc.shell;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import android.os.VibrationEffect;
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
  @DisplayName("ticks the motor for every character a selection end passes")
  void char_is_a_tick() {
    Haptics.Pulse tick = Haptics.pulseFor("char");
    assertEquals(VibrationEffect.Composition.PRIMITIVE_TICK, tick.primitive);
    assertEquals(VibrationEffect.EFFECT_TICK, tick.fallback);
  }

  @Test
  @DisplayName("clicks the motor for every word a selection end passes")
  void word_is_a_click() {
    Haptics.Pulse word = Haptics.pulseFor("word");
    assertEquals(VibrationEffect.Composition.PRIMITIVE_CLICK, word.primitive);
    assertEquals(VibrationEffect.EFFECT_CLICK, word.fallback);
  }

  @Test
  @DisplayName("clicks harder past a sentence and thuds past a paragraph")
  void sentence_and_paragraph_are_firmer() {
    Haptics.Pulse word = Haptics.pulseFor("word");
    Haptics.Pulse sentence = Haptics.pulseFor("sentence");
    Haptics.Pulse paragraph = Haptics.pulseFor("paragraph");
    assertEquals(VibrationEffect.Composition.PRIMITIVE_CLICK, sentence.primitive);
    assertTrue(sentence.scale > word.scale);
    assertEquals(VibrationEffect.Composition.PRIMITIVE_THUD, paragraph.primitive);
    assertEquals(VibrationEffect.EFFECT_HEAVY_CLICK, paragraph.fallback);
  }

  @Test
  @DisplayName("leaves presses and confirmations to the system's touch feedback")
  void press_and_confirm_have_no_pulse() {
    assertNull(Haptics.pulseFor("press"));
    assertNull(Haptics.pulseFor("confirm"));
    assertNull(Haptics.pulseFor(null));
  }
}
