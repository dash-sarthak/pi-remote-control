package pichat;

import android.view.MotionEvent;

/** The contract between the shell's test-run hands, pi-serve and the page (see public/bench.js). */
final class Bench {
  /** What {@link #actionFor} answers for a touch kind it does not know. */
  static final int NO_ACTION = -1;

  private Bench() {}

  /**
   * @param kind a touch kind from the page: {@code down}, {@code move} or {@code up}
   * @return the matching {@link MotionEvent} action, or {@link #NO_ACTION}
   */
  static int actionFor(String kind) {
    if ("down".equals(kind)) {
      return MotionEvent.ACTION_DOWN;
    }
    if ("move".equals(kind)) {
      return MotionEvent.ACTION_MOVE;
    }
    if ("up".equals(kind)) {
      return MotionEvent.ACTION_UP;
    }
    return NO_ACTION;
  }

  /**
   * @param css a coordinate in the page's css px
   * @param density the display's device pixels per css px
   * @return the coordinate in the WebView's pixels
   */
  static float toPixels(float css, float density) {
    return css * density;
  }

  /**
   * @param id a valid run id (see {@link ScreenCapture#isCaptureId})
   * @return where the shell posts the run's contact sheet
   */
  static String framesUrl(String id) {
    return ShellPolicy.HOME + "api/bench/" + id + "/frames";
  }

  /**
   * @param id a valid run id
   * @return javascript telling the page the run's frames are in, so it can take the test screen
   *     down
   */
  static String doneScript(String id) {
    return "typeof window.piChatBenchDone === 'function' && window.piChatBenchDone('" + id + "')";
  }
}
