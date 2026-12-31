package dev.pirc.shell;

import java.util.function.Consumer;

/**
 * The file input waiting for Android's picker. The WebView opens no further picker until the last
 * request was answered, so each one gets exactly one answer: what was picked, or {@code null} when
 * the picker was cancelled or a newer request replaced it. Main thread only.
 *
 * @param <T> what the picker returns
 */
final class PendingPick<T> {
  private Consumer<T> waiting;

  /**
   * Holds a request until the picker's result, cancelling any earlier one.
   *
   * @param request takes the answer
   */
  void waitFor(Consumer<T> request) {
    answer(null);
    waiting = request;
  }

  /**
   * Answers the waiting request.
   *
   * @param picked what was picked; null when nothing was
   * @return whether a request was waiting
   */
  boolean answer(T picked) {
    if (waiting == null) {
      return false;
    }
    Consumer<T> request = waiting;
    waiting = null;
    request.accept(picked);
    return true;
  }
}
