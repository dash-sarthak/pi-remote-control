package pichat;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("choosing the display mode the shell asks for")
class RefreshRateTest {
  @Test
  @DisplayName("picks the fastest refresh rate at the current resolution")
  void fastest_at_current_resolution() {
    RefreshRate.Mode[] modes = {
      new RefreshRate.Mode(1, 1440, 3168, 60f),
      new RefreshRate.Mode(2, 1440, 3168, 120f),
      new RefreshRate.Mode(3, 1440, 3168, 90f),
    };
    assertEquals(2, RefreshRate.fastestModeAt(modes, 1440, 3168));
  }

  @Test
  @DisplayName("never trades the resolution for a faster mode")
  void keeps_resolution() {
    RefreshRate.Mode[] modes = {
      new RefreshRate.Mode(1, 1440, 3168, 60f),
      new RefreshRate.Mode(2, 1080, 2376, 144f),
      new RefreshRate.Mode(3, 1440, 3168, 120f),
    };
    assertEquals(3, RefreshRate.fastestModeAt(modes, 1440, 3168));
  }

  @Test
  @DisplayName("asks for nothing when no mode matches the current resolution")
  void no_match_is_no_preference() {
    RefreshRate.Mode[] modes = {new RefreshRate.Mode(4, 1080, 2376, 120f)};
    assertEquals(RefreshRate.NO_PREFERENCE, RefreshRate.fastestModeAt(modes, 1440, 3168));
    assertEquals(
        RefreshRate.NO_PREFERENCE, RefreshRate.fastestModeAt(new RefreshRate.Mode[0], 1440, 3168));
  }

  @Test
  @DisplayName("votes for the high frame-rate category from Android 15 on")
  void high_category_from_android_15() {
    assertEquals(false, RefreshRate.votesHighCategory(34));
    assertEquals(true, RefreshRate.votesHighCategory(35));
    assertEquals(true, RefreshRate.votesHighCategory(36));
  }
}
