package dev.pirc.shell;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.util.Log;
import android.graphics.Insets;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsAnimation;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.List;
import org.json.JSONObject;

/**
 * The phone app's shell: a full-screen WebView loading the app's UI from the APK assets, with
 * small Java bridges for the device boundaries (decision 2026-12-19, PLAN.md). The window draws
 * edge to edge; the page learns the system bar heights as css variables and the shell pads the
 * keyboard, following PiChat's proven behavior. Every {@link PairingSecretStore} interaction and
 * haptic arrives through {@link Bridge}; the capability-token scheme lands with the real UI
 * (apps/android/README.md).
 */
public final class MainActivity extends Activity {
  /** The logcat tag the shell logs under; scripts assert on it after launch. */
  public static final String TAG = "pirc";

  private final KeyboardHeight keyboardHeight = new KeyboardHeight();
  private String insetScript = ShellInsets.script(new int[] {0, 0});
  private WebView web;
  private PairingSecretStore secrets;
  private AssetServer assets;
  /** A pirc://pair link that arrived before the page could take it; main thread. */
  private String pendingPairLink;
  /** A navigation request (`open` extra) that arrived before the page; main thread. */
  private String pendingNav;
  /** Set once the page reports its link listener in place; then links flush to it. */
  private boolean pageReady;
  /** The WebView's camera request, held until Android's runtime answer arrives. */
  private PermissionRequest pendingCapture;
  /** Which runtime request the held capture belongs to. */
  private static final int ASK_CAMERA = 1;

  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    secrets = new PairingSecretStore(this);

    FrameLayout root = new FrameLayout(this);
    web = new WebView(this);
    WebSettings settings = web.getSettings();
    settings.setJavaScriptEnabled(true);
    settings.setDomStorageEnabled(true);
    web.setHapticFeedbackEnabled(false);
    web.setWebViewClient(new ShellClient());
    web.setWebChromeClient(new ShellChrome());
    web.addJavascriptInterface(new Bridge(), "shellBridge");
    root.addView(web);
    setContentView(root);

    drawEdgeToEdge(root);
    try {
      assets = new AssetServer(ensureAssets());
      assets.start();
    } catch (IOException e) {
      Log.e(TAG, "the asset server could not start", e);
    }
    if (assets != null) {
      web.loadUrl("http://127.0.0.1:" + assets.getPort() + "/");
    }
    maybeConsumePairLink(getIntent());
    maybeConsumeNav(getIntent());
  }

  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    maybeConsumePairLink(intent);
    maybeConsumeNav(intent);
  }

  /**
   * Takes a `pirc://pair` link out of an intent; the QR code and any pasted link open the app
   * this way (the manifest's view intent). The page is offered it at once when ready, else it
   * waits in {@link #pendingPairLink} for the page's first load.
   *
   * @param intent the launching or new intent; its data may be null
   */
  private void maybeConsumePairLink(Intent intent) {
    Uri data = intent.getData();
    if (data == null || !"pirc".equals(data.getScheme())) {
      return;
    }
    pendingPairLink = data.toString();
    flushPairLink();
  }

  /** Offers the held link to the page, when the page and the link are both present. */
  private void flushPairLink() {
    if (web == null || !pageReady || pendingPairLink == null) {
      return;
    }
    String link = pendingPairLink;
    pendingPairLink = null;
    web.post(
        () ->
            web.evaluateJavascript(
                "window.consumePairLink(" + JSONObject.quote(link) + ")", null));
  }

  /** Offers the held navigation request (`open` extra) to the page, when it is ready. */
  private void flushNav() {
    if (web == null || !pageReady || pendingNav == null) {
      return;
    }
    String value = pendingNav;
    pendingNav = null;
    web.post(
        () ->
            web.evaluateJavascript("window.consumeNav(" + JSONObject.quote(value) + ")", null));
  }

  /**
   * Takes a navigation request out of an intent's `open` string extra: a project's cwd on the
   * projects screen, or `new` on a sessions screen. Held until the page can take it.
   *
   * @param intent the launching or new intent; extras may be absent
   */
  private void maybeConsumeNav(Intent intent) {
    String value = intent.getStringExtra("open");
    if (value == null) {
      return;
    }
    pendingNav = value;
    flushNav();
  }

  /**
   * Copies the APK's assets into private storage, where {@link AssetServer} can serve them as
   * real files, and returns that directory. Re-copied on every launch: the set is a few
   * hundred kilobytes, and never serving stale UI beats caching it. Layout:
   * `files/www/current/…`.
   *
   * @return the directory the asset server must serve
   * @throws IOException when the copy fails
   */
  private File ensureAssets() throws IOException {
    File www = new File(getFilesDir(), "www");
    File dir = new File(www, "current");
    deleteRecursively(www);
    copyAssetDir("", dir);
    return dir;
  }

  /**
   * Deletes a directory and everything under it.
   *
   * @param dir the directory to remove; missing is fine
   */
  private static void deleteRecursively(File dir) {
    File[] children = dir.listFiles();
    if (children != null) {
      for (File child : children) {
        deleteRecursively(child);
      }
    }
    dir.delete();
  }

  /**
   * Copies one asset directory, recursively, into private storage.
   *
   * @param from the asset path to copy, `""` for the assets root
   * @param to the private-storage directory to fill
   * @throws IOException when reading an asset or writing a file fails
   */
  private void copyAssetDir(String from, File to) throws IOException {
    if (!to.isDirectory() && !to.mkdirs()) {
      throw new IOException("could not create " + to);
    }
    for (String name : getAssets().list(from)) {
      String child = from.isEmpty() ? name : from + "/" + name;
      File target = new File(to, name);
      if (getAssets().list(child).length == 0) {
        try (InputStream in = getAssets().open(child);
            OutputStream out = new FileOutputStream(target)) {
          byte[] buffer = new byte[16 * 1024];
          int read;
          while ((read = in.read(buffer)) != -1) {
            out.write(buffer, 0, read);
          }
        }
      } else {
        copyAssetDir(child, target);
      }
    }
  }

  @Override
  protected void onDestroy() {
    if (web != null) {
      web.destroy();
      web = null;
    }
    super.onDestroy();
  }

  /**
   * Draws the window edge to edge, over the system bars and any cutout, so sheets and backdrops
   * cover them like the rest of the UI. The page learns the bar heights as css variables; the
   * keyboard pads the root instead, since an edge-to-edge window no longer resizes for it. The
   * page moves once per keyboard change, not frame by frame with its slide: following the slide
   * made the composer visibly jump behind the keyboard (PiChat). The height comes from {@link
   * KeyboardHeight}, since a re-opening keyboard over-reports it until its slide ends.
   *
   * <p>The keyboard inset is removed before the insets reach the WebView. Left in, the WebView
   * shrinks its own visual viewport for the keyboard and pans the page to keep the focused
   * composer in view, on top of the root padding shrinking the WebView.
   *
   * <p>The window always covers the display cutout. By default Android allows that only while the
   * status bar covers the cutout, so hiding the bar for a full-screen viewer pushed the whole
   * window down out of it, and the photo jerked and re-fit to the shorter window (PiChat).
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
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      root.setWindowInsetsAnimationCallback(new KeyboardSlide());
    }
  }

  /**
   * Tells {@link KeyboardHeight} when the keyboard slides, so a re-opening keyboard's oversized
   * report is padded at its settled height. Lays nothing out itself and lets the insets continue
   * to the WebView. On Android 10 and older there are no animation callbacks; there the shell
   * trusts each report ({@link KeyboardHeight} handles both).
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
   * Pads the root by the keyboard above the navigation bar and tells the page the bar heights,
   * only when they changed. The page clears the navigation bar itself, keyboard or not, so the
   * keyboard never re-styles the page. The bar heights ignore visibility: hiding the status bar
   * for a full-screen viewer must not re-lay out the page. A side cutout (landscape) pads the
   * root.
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

  /**
   * Plays a pulse on the vibration motor: its composition primitive where the motor supports it
   * (Android 11+), else its predefined effect (Android 10+); silent on older phones.
   *
   * @param pulse the pulse to play
   */
  private void pulseMotor(Haptics.Pulse pulse) {
    Vibrator vibrator = getSystemService(Vibrator.class);
    if (vibrator == null || !vibrator.hasVibrator()) {
      return;
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
        && vibrator.areAllPrimitivesSupported(pulse.primitive)) {
      vibrator.vibrate(
          VibrationEffect.startComposition().addPrimitive(pulse.primitive, pulse.scale).compose());
    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      vibrator.vibrate(VibrationEffect.createPredefined(pulse.fallback));
    }
  }

  /** The WebView client for the shell's page: insets once per load. */
  private final class ShellClient extends WebViewClient {
    @Override
    public void onPageFinished(WebView view, String url) {
      // The page may have loaded before or after the first insets; always deliver them once.
      view.evaluateJavascript(insetScript, null);
    }
  }

  /** The WebChrome client: grants the page's own origin the camera, after the runtime ask. */
  private final class ShellChrome extends WebChromeClient {
    @Override
    public void onPermissionRequest(PermissionRequest request) {
      boolean wantsCamera = false;
      for (String resource : request.getResources()) {
        wantsCamera |= PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource);
      }
      if (!wantsCamera) {
        request.deny();
        return;
      }
      if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
        request.grant(request.getResources());
        return;
      }
      pendingCapture = request;
      requestPermissions(new String[] {Manifest.permission.CAMERA}, ASK_CAMERA);
    }
  }

  @Override
  public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
    super.onRequestPermissionsResult(requestCode, permissions, results);
    if (requestCode != ASK_CAMERA || pendingCapture == null) {
      return;
    }
    PermissionRequest request = pendingCapture;
    pendingCapture = null;
    if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
      request.grant(request.getResources());
    } else {
      request.deny();
    }
  }

  /**
   * The JavaScript-to-Java boundary. Android injects it into every frame the WebView ever loads,
   * so every method must validate its input; the capability-token scheme that pins the bridge to
   * the app page lands with the real UI (apps/android/README.md). Calls arrive on binder threads;
   * keep every method small and off the main thread.
   */
  public final class Bridge {
    /** Called by the page once its UI booted; proves the bridge path end to end. */
    @JavascriptInterface
    public void ready(String version) {
      Log.i(TAG, "ready " + version);
    }

    /** Logs a line from the page under the shell's tag, for scripts and debugging. */
    @JavascriptInterface
    public void log(String line) {
      Log.i(TAG, "page: " + line);
    }

    /**
     * Plays a haptic for a kind ({@code press}, {@code confirm}, {@code char}, {@code word},
     * {@code sentence}, {@code paragraph}); unknown kinds are ignored.
     *
     * @param kind the haptic kind from the page; may be null
     */
    @JavascriptInterface
    public void haptic(String kind) {
      Haptics.Pulse pulse = Haptics.pulseFor(kind);
      if (pulse != null) {
        pulseMotor(pulse);
        return;
      }
      int feedback = Haptics.feedbackFor(kind);
      if (feedback != Haptics.NONE) {
        web.post(() -> web.performHapticFeedback(feedback, Haptics.FLAGS));
      }
    }

    /**
     * @return the stored pairing secret, or {@code null} when none is stored
     */
    @JavascriptInterface
    public String getSecret() {
      return secrets.get();
    }

    /** Reports this phone's model, as `pair --list` shows the device. */
    @JavascriptInterface
    public String deviceName() {
      return Build.MODEL;
    }

    /**
     * The page's link listener is in place: later deep links flush at once, and any link that
     * arrived earlier goes now. Called from the WebView's binder thread.
     */
    @JavascriptInterface
    public void linkListenerReady() {
      web.post(
          () -> {
            pageReady = true;
            flushPairLink();
            flushNav();
          });
    }

    /** Copies text to the clipboard; the code-copy buttons in a reply use it. */
    @JavascriptInterface
    public void copy(String text) {
      web.post(
          () -> {
            ClipboardManager clipboard = getSystemService(ClipboardManager.class);
            if (clipboard != null) {
              clipboard.setPrimaryClip(ClipData.newPlainText("Pi RC", text));
            }
          });
    }

    /**
     * Stores the page's pairing secret at rest, replacing any earlier one.
     *
     * @param secret 64 lowercase hex characters; malformed input is logged and ignored
     */
    @JavascriptInterface
    public void putSecret(String secret) {
      try {
        secrets.put(secret);
      } catch (IllegalArgumentException e) {
        Log.w(TAG, "rejected a malformed secret");
      }
    }
  }
}
