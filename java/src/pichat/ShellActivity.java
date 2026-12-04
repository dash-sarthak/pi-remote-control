package pichat;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.KeyEvent;
import android.view.PixelCopy;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsAnimation;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Full-screen WebView onto pi-serve; all product behavior lives in the web layer. */
public final class ShellActivity extends Activity {
  private static final int PICK_FILES = 1;

  private WebView web;
  private ValueCallback<Uri[]> pendingFiles;
  private final KeyboardHeight keyboardHeight = new KeyboardHeight();
  private String insetScript = ShellInsets.script(new int[] {0, 0});
  private final ExecutorService uploads = Executors.newSingleThreadExecutor();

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
    web.addJavascriptInterface(new ShellBridge(), "PiChatShell");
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
   *
   * <p>The window always covers the display cutout. By default Android lets it there only while the
   * status bar covers the cutout, so hiding the bar for the photo viewer pushed the whole window
   * down out of it, and the photo jerked and re-fit to the shorter window.
   */
  private void drawEdgeToEdge(FrameLayout root) {
    getWindow().setDecorFitsSystemWindows(false);
    WindowManager.LayoutParams params = getWindow().getAttributes();
    params.layoutInDisplayCutoutMode =
        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
    getWindow().setAttributes(params);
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
   * never re-styles the page. The bar heights ignore visibility: hiding the status bar for the
   * photo viewer must not re-lay out the page. A side cutout (landscape) pads the root.
   *
   * @param view the shell's root view
   * @param insets the window insets to apply
   */
  private void applyInsets(View view, WindowInsets insets) {
    Insets bars =
        insets.getInsetsIgnoringVisibility(
            WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
    Insets cutout = insets.getInsets(WindowInsets.Type.displayCutout());
    int keyboard =
        keyboardHeight.height(
            insets.getInsets(WindowInsets.Type.ime()).bottom,
            insets.isVisible(WindowInsets.Type.ime()));
    view.setPadding(
        cutout.left, 0, cutout.right, ShellInsets.keyboardPadding(keyboard, bars.bottom));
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
    uploads.shutdown();
    web.destroy();
    super.onDestroy();
  }

  /**
   * Back first asks the page to close its topmost overlay ({@code window.piChatBack}); with nothing
   * to close, the app goes to the background like a native chat app, and runs keep going.
   */
  @Override
  public boolean onKeyDown(int keyCode, KeyEvent event) {
    if (keyCode != KeyEvent.KEYCODE_BACK) {
      return super.onKeyDown(keyCode, event);
    }
    web.evaluateJavascript(
        "typeof window.piChatBack === 'function' && window.piChatBack() === true",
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
   * Native services for the web layer, exposed as {@code window.PiChatShell}. Only pi-serve pages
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

    /**
     * Hides or shows the status bar for the full-screen photo viewer; called from the WebView's
     * binder thread. Swiping from the top still reveals the shade transiently.
     *
     * @param on true to hide the status bar
     */
    @JavascriptInterface
    public void immersive(boolean on) {
      web.post(
          () -> {
            if (Build.VERSION.SDK_INT < 30) {
              return;
            }
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller == null) {
              return;
            }
            if (on) {
              controller.setSystemBarsBehavior(
                  WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
              controller.hide(WindowInsets.Type.statusBars());
            } else {
              controller.show(WindowInsets.Type.statusBars());
            }
          });
    }

    /**
     * Captures the app's window and posts the PNG to pi-serve's capture {@code id}, then calls
     * {@code window.piChatCaptured(id)}; called from the WebView's binder thread.
     *
     * @param id the capture request's id; anything but a pi-serve id is ignored
     */
    @JavascriptInterface
    public void capture(String id) {
      if (ScreenCapture.isCaptureId(id)) {
        web.post(() -> copyWindow(id));
      }
    }
  }

  /**
   * Copies the app's window, as the user sees it, and hands the pixels to {@link #upload}. Runs on
   * the main thread; the copy's result arrives there too.
   *
   * @param id a valid capture id
   */
  private void copyWindow(String id) {
    View decor = getWindow().getDecorView();
    if (decor.getWidth() <= 0 || decor.getHeight() <= 0) {
      uploads.execute(() -> fail(id, "the app window has no size"));
      return;
    }
    Bitmap bitmap =
        Bitmap.createBitmap(decor.getWidth(), decor.getHeight(), Bitmap.Config.ARGB_8888);
    PixelCopy.request(
        getWindow(),
        bitmap,
        result -> {
          if (result == PixelCopy.SUCCESS) {
            uploads.execute(() -> upload(id, bitmap));
          } else {
            bitmap.recycle();
            uploads.execute(() -> fail(id, "PixelCopy failed with result " + result));
          }
        },
        new Handler(Looper.getMainLooper()));
  }

  /** Encodes the capture as PNG and posts it to pi-serve; runs on the upload thread. */
  private void upload(String id, Bitmap bitmap) {
    ByteArrayOutputStream png = new ByteArrayOutputStream();
    bitmap.compress(Bitmap.CompressFormat.PNG, 100, png);
    bitmap.recycle();
    post(id, "image/png", png.toByteArray());
  }

  /** Reports why a capture failed; runs on the upload thread. */
  private void fail(String id, String message) {
    post(id, "application/json", ScreenCapture.errorJson(message).getBytes(StandardCharsets.UTF_8));
  }

  /**
   * Posts a capture's result to pi-serve, then tells the page the capture is done. A failed post is
   * dropped: pi-serve times the request out and reports that to the model.
   */
  private void post(String id, String contentType, byte[] body) {
    try {
      HttpURLConnection connection =
          (HttpURLConnection) URI.create(ScreenCapture.uploadUrl(id)).toURL().openConnection();
      connection.setRequestMethod("POST");
      connection.setDoOutput(true);
      connection.setRequestProperty("Content-Type", contentType);
      connection.setFixedLengthStreamingMode(body.length);
      try (OutputStream out = connection.getOutputStream()) {
        out.write(body);
      }
      connection.getResponseCode();
      connection.disconnect();
    } catch (IOException e) {
      // pi-serve times the request out.
    }
    web.post(() -> web.evaluateJavascript(ScreenCapture.doneScript(id), null));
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
