package dev.pirc.shell;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * The WebView opens no further picker for a file input until the last one was answered, so every
 * request must get exactly one answer, {@code null} when nothing was picked.
 */
@DisplayName("a file input waiting for the picker")
class PendingPickTest {
  private final List<String> first = new ArrayList<>();
  private final List<String> second = new ArrayList<>();
  private final PendingPick<String> pick = new PendingPick<>();

  @Test
  @DisplayName("gets the picked file, once")
  void answers_once() {
    pick.waitFor(first::add);
    assertTrue(pick.answer("photo"));
    assertFalse(pick.answer("late"));
    assertEquals(List.of("photo"), first);
  }

  @Test
  @DisplayName("is told when the picker was cancelled, and the next pick works")
  void cancel_then_pick() {
    pick.waitFor(first::add);
    assertTrue(pick.answer(null));
    pick.waitFor(second::add);
    assertTrue(pick.answer("photo"));
    assertEquals(Arrays.asList((String) null), first);
    assertEquals(List.of("photo"), second);
  }

  @Test
  @DisplayName("is cancelled when a newer request replaces it")
  void newer_request_cancels_the_older() {
    pick.waitFor(first::add);
    pick.waitFor(second::add);
    assertTrue(pick.answer("photo"));
    assertEquals(Arrays.asList((String) null), first);
    assertEquals(List.of("photo"), second);
  }

  @Test
  @DisplayName("leaves a result nobody waits for unhandled")
  void nothing_pending() {
    assertFalse(pick.answer("photo"));
  }
}
