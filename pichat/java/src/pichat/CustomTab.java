package pichat;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

/**
 * Opens a link as a Custom Tab — the user's browser rendered as a sheet over the app — using the
 * Custom Tabs protocol extras directly, with no support library. A browser without Custom Tabs
 * support ignores the extras and opens the url normally.
 */
final class CustomTab {
  /** Intent extra carrying the Custom Tabs session; must be present even when unused. */
  static final String SESSION = "android.support.customtabs.extra.SESSION";

  /** Intent extra tinting the browser toolbar like the app. */
  static final String TOOLBAR_COLOR = "android.support.customtabs.extra.TOOLBAR_COLOR";

  private CustomTab() {}

  /**
   * Builds the launch intent for a Custom Tab over this app. A null session binder means the
   * browser renders on its own, with no callbacks; the activity context keeps it from needing
   * {@code FLAG_ACTIVITY_NEW_TASK}.
   *
   * @param url the navigation target that leaves the shell
   * @param toolbarColor argb color for the browser toolbar
   * @return an {@link Intent#ACTION_VIEW} intent carrying the Custom Tabs extras
   */
  static Intent intent(Uri url, int toolbarColor) {
    Bundle extras = new Bundle();
    extras.putBinder(SESSION, null);
    Intent intent = new Intent(Intent.ACTION_VIEW, url);
    intent.putExtras(extras);
    intent.putExtra(TOOLBAR_COLOR, toolbarColor);
    return intent;
  }
}
