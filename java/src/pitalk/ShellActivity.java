package pitalk;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsAnimation;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import java.util.List;

/** Full-screen WebView onto pi-serve; all product behavior lives in the web layer. */
public final class ShellActivity extends Activity {
  private static final int PICK_FILES = 1;

  private WebView web;
  private ValueCallback<Uri[]> pendingFiles;
  private final KeyboardHeight keyboardHeight = new KeyboardHeight();
  private String insetScript = ShellInsets.script(new int[] {0, 0});

  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    web = new WebView(this);
    web.setBackgroundColor(Color.parseColor(OfflinePage.BACKGROUND));
    WebSettings settings = web.getSettings();
    settings.setJavaScriptEnabled(true);
    settings.setDomStorageEnabled(true);
    web.setWebViewClient(new ShellClient());
    web.setWebChromeClient(new ShellChrome());
    web.addJavascriptInterface(new ShellBridge(), "PiTalkShell");
    FrameLayout root = new FrameLayout(this);
    root.addView(web);
    setContentView(root);
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      drawEdgeToEdge(root);
    }
    web.loadUrl(ShellPolicy.HOME);
  }

  /**
   * Lets the page draw under the transparent status and navigation bars, so overlays (drawer,
   * sheets, backdrops) cover them like the rest of the UI. The page learns the bar heights as css
   * variables; the keyboard pads the root instead, since an edge-to-edge window no longer resizes
   * for it. The page moves once per keyboard change, not frame by frame with its slide: following
   * the slide made the composer visibly jump behind the keyboard. The height comes from {@link
   * KeyboardHeight}, since a re-opening keyboard over-reports it until its slide ends.
   *
   * <p>The keyboard inset is removed before the insets reach the WebView. Left in, the WebView
   * shrinks its own visual viewport for the keyboard and pans the page to keep the focused composer
   * in view, on top of the root padding shrinking the WebView.
   */
  private void drawEdgeToEdge(FrameLayout root) {
    getWindow().setDecorFitsSystemWindows(false);
    root.setOnApplyWindowInsetsListener(
        (view, insets) -> {
          applyInsets(view, insets);
          return withoutKeyboard(insets);
        });
    root.setWindowInsetsAnimationCallback(new KeyboardSlide());
  }

  /**
   * Tells {@link KeyboardHeight} when the keyboard slides, so a re-opening keyboard's oversized
   * report is padded at its settled height. Lays nothing out itself and lets the insets continue to
   * the WebView.
   */
  private final class KeyboardSlide extends WindowInsetsAnimation.Callback {
    KeyboardSlide() {
      super(DISPATCH_MODE_CONTINUE_ON_SUBTREE);
    }

    @Override
    public void onPrepare(WindowInsetsAnimation animation) {
      if ((animation.getTypeMask() & WindowInsets.Type.ime()) != 0) {
        keyboardHeight.slideStarted();
      }
    }

    @Override
    public WindowInsets onProgress(WindowInsets insets, List<WindowInsetsAnimation> running) {
      return insets;
    }

    @Override
    public void onEnd(WindowInsetsAnimation animation) {
      if ((animation.getTypeMask() & WindowInsets.Type.ime()) == 0) {
        return;
      }
      WindowInsets now = getWindow().getDecorView().getRootWindowInsets();
      keyboardHeight.slideEnded(
          now == null ? 0 : now.getInsets(WindowInsets.Type.ime()).bottom,
          now != null && now.isVisible(WindowInsets.Type.ime()));
    }
  }

  /**
   * @param insets window insets as the root receives them
   * @return the same insets with the keyboard zeroed, for the WebView
   */
  private static WindowInsets withoutKeyboard(WindowInsets insets) {
    return new WindowInsets.Builder(insets).setInsets(WindowInsets.Type.ime(), Insets.NONE).build();
  }

  /**
   * Pads the root by the keyboard above the navigation bar and tells the page the bar heights, only
   * when they changed. The page clears the navigation bar itself, keyboard or not, so the keyboard
   * never re-styles the page.
   *
   * @param view the shell's root view
   * @param insets the window insets to apply
   */
  private void applyInsets(View view, WindowInsets insets) {
    Insets bars =
        insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
    int keyboard =
        keyboardHeight.height(
            insets.getInsets(WindowInsets.Type.ime()).bottom,
            insets.isVisible(WindowInsets.Type.ime()));
    view.setPadding(0, 0, 0, ShellInsets.keyboardPadding(keyboard, bars.bottom));
    float density = getResources().getDisplayMetrics().density;
    String script = ShellInsets.script(ShellInsets.cssInsets(bars.top, bars.bottom, density));
    if (!script.equals(insetScript)) {
      insetScript = script;
      web.evaluateJavascript(insetScript, null);
    }
  }

  @Override
  protected void onResume() {
    super.onResume();
    web.onResume();
  }

  @Override
  protected void onPause() {
    web.onPause();
    super.onPause();
  }

  @Override
  protected void onDestroy() {
    web.destroy();
    super.onDestroy();
  }

  /**
   * Back first asks the page to close its topmost overlay ({@code window.piTalkBack}); with nothing
   * to close, the app goes to the background like a native chat app, and runs keep going.
   */
  @Override
  public boolean onKeyDown(int keyCode, KeyEvent event) {
    if (keyCode != KeyEvent.KEYCODE_BACK) {
      return super.onKeyDown(keyCode, event);
    }
    web.evaluateJavascript(
        "typeof window.piTalkBack === 'function' && window.piTalkBack() === true",
        result -> {
          if (!ShellPolicy.pageHandledBack(result)) {
            moveTaskToBack(true);
          }
        });
    return true;
  }

  @Override
  protected void onActivityResult(int requestCode, int resultCode, Intent data) {
    if (requestCode != PICK_FILES || pendingFiles == null) {
      super.onActivityResult(requestCode, resultCode, data);
      return;
    }
    pendingFiles.onReceiveValue(pickedFiles(resultCode, data));
    pendingFiles = null;
  }

  /**
   * @return every uri a document picker returned, including multi-select {@link ClipData}; null
   *     when the user cancelled
   */
  private static Uri[] pickedFiles(int resultCode, Intent data) {
    if (resultCode != RESULT_OK || data == null) {
      return null;
    }
    ClipData clip = data.getClipData();
    if (clip == null) {
      return WebChromeClient.FileChooserParams.parseResult(resultCode, data);
    }
    Uri[] uris = new Uri[clip.getItemCount()];
    for (int i = 0; i < uris.length; i++) {
      uris[i] = clip.getItemAt(i).getUri();
    }
    return uris;
  }

  private final class ShellClient extends WebViewClient {
    @Override
    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
      String url = request.getUrl().toString();
      if (ShellPolicy.staysInShell(url)) {
        return false;
      }
      try {
        startActivity(CustomTab.intent(request.getUrl(), Color.parseColor(OfflinePage.BACKGROUND)));
      } catch (ActivityNotFoundException e) {
        return true;
      }
      return true;
    }

    @Override
    public void onPageFinished(WebView view, String url) {
      view.evaluateJavascript(insetScript, null);
    }

    @Override
    public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
      if (request.isForMainFrame()) {
        view.loadDataWithBaseURL(null, OfflinePage.html(), "text/html", "utf-8", null);
      }
    }
  }

  /**
   * Native services for the web layer, exposed as {@code window.PiTalkShell}. Only pi-serve pages
   * load in this WebView; every other url is handed to the system by {@link ShellClient}.
   */
  private final class ShellBridge {
    /**
     * Plays system haptic feedback; called from the WebView's binder thread.
     *
     * @param kind a {@link Haptics} kind; unknown kinds are ignored
     */
    @JavascriptInterface
    public void haptic(String kind) {
      int feedback = Haptics.feedbackFor(kind);
      if (feedback != Haptics.NONE) {
        web.post(() -> web.performHapticFeedback(feedback));
      }
    }
  }

  private final class ShellChrome extends WebChromeClient {
    @Override
    public boolean onShowFileChooser(
        WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
      if (pendingFiles != null) {
        pendingFiles.onReceiveValue(null);
      }
      try {
        startActivityForResult(params.createIntent(), PICK_FILES);
      } catch (ActivityNotFoundException e) {
        pendingFiles = null;
        return false;
      }
      pendingFiles = callback;
      return true;
    }
  }
}
