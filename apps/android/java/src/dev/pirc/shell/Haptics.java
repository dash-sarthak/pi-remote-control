package dev.pirc.shell;

import android.os.VibrationEffect;
import android.view.HapticFeedbackConstants;

/** Maps the web layer's haptic kinds onto Android's system haptic feedback constants. */
final class Haptics {
  /** Returned for kinds with no haptic; never passed to the system. */
  static final int NONE = -1;

  /**
   * Flags for every haptic the page asks for. The WebView's own haptics are off ({@code
   * setHapticFeedbackEnabled(false)}): it buzzed on every long press the page took over, a beat
   * before the page's own press haptic, so a long press vibrated twice.
   */
  static final int FLAGS = HapticFeedbackConstants.FLAG_IGNORE_VIEW_SETTING;

  private Haptics() {}

  /**
   * @param kind a haptic kind from the web layer ({@code press}, {@code confirm}); may be null
   * @return the matching {@link HapticFeedbackConstants} value, or {@link #NONE}
   */
  static int feedbackFor(String kind) {
    if ("press".equals(kind)) {
      return HapticFeedbackConstants.LONG_PRESS;
    }
    if ("confirm".equals(kind)) {
      return HapticFeedbackConstants.CONFIRM;
    }

    return NONE;
  }

  /**
   * One pulse of the vibration motor: a composition primitive at a strength, and the predefined
   * effect to play where primitives are not supported.
   */
  static final class Pulse {
    final int primitive;
    final float scale;
    final int fallback;

    Pulse(int primitive, float scale, int fallback) {
      this.primitive = primitive;
      this.scale = scale;
      this.fallback = fallback;
    }
  }

  /**
   * The motor pulse for a selection end passing a boundary. These drive the vibrator directly:
   * the system's text-handle tick was too faint to feel each word (PiChat, user, 2026-12-06).
   *
   * @param kind {@code char}, {@code word}, {@code sentence} or {@code paragraph}; may be null
   * @return a tick per character, a click per word, a harder click per sentence, a thud per
   *     paragraph; null for every other kind, which keeps the system's touch feedback
   */
  static Pulse pulseFor(String kind) {
    if ("char".equals(kind)) {
      return new Pulse(VibrationEffect.Composition.PRIMITIVE_TICK, 1f, VibrationEffect.EFFECT_TICK);
    }
    if ("word".equals(kind)) {
      return new Pulse(
          VibrationEffect.Composition.PRIMITIVE_CLICK, 0.7f, VibrationEffect.EFFECT_CLICK);
    }
    if ("sentence".equals(kind)) {
      return new Pulse(
          VibrationEffect.Composition.PRIMITIVE_CLICK, 1f, VibrationEffect.EFFECT_HEAVY_CLICK);
    }
    if ("paragraph".equals(kind)) {
      return new Pulse(
          VibrationEffect.Composition.PRIMITIVE_THUD, 1f, VibrationEffect.EFFECT_HEAVY_CLICK);
    }
    return null;
  }
}
