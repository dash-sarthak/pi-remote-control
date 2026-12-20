package pichat;

import java.util.regex.Pattern;

/** The contract between the shell's window captures, pi-serve and the page. */
final class ScreenCapture {
  /** A capture id as pi-serve mints them (a UUID); nothing that could escape a url or a script. */
  private static final Pattern ID = Pattern.compile("[0-9a-f-]{8,64}");

  private ScreenCapture() {}

  /**
   * @param id an id the page passed in
   * @return whether it is safe to place in a url path and a quoted script string
   */
  static boolean isCaptureId(String id) {
    return id != null && ID.matcher(id).matches();
  }

  /**
   * @param id a valid capture id
   * @return where the shell posts the capture's PNG, or its JSON error
   */
  static String uploadUrl(String id) {
    return ShellPolicy.HOME + "api/captures/" + id;
  }

  /**
   * @param id a valid capture id
   * @return javascript telling the page the capture is done
   */
  static String doneScript(String id) {
    return "typeof window.piChatCaptured === 'function' && window.piChatCaptured('" + id + "')";
  }

  /**
   * @param message why the capture failed
   * @return a JSON {@code {"error": message}} body
   */
  static String errorJson(String message) {
    return "{\"error\":\"" + message.replace("\\", "\\\\").replace("\"", "\\\"") + "\"}";
  }
}
