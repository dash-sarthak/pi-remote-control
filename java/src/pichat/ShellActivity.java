package pichat;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Paint;
import android.graphics.Rect;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.view.Display;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.PixelCopy;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsAnimation;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import java.io.ByteArrayOutputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.net.ssl.HttpsURLConnection;

/** Full-screen WebView onto pi-serve; all product behavior lives in the web layer. */
public final class ShellActivity extends Activity {
  private static final int PICK_FILES = 1;
  private static final int ASK_MIC = 2;

  private WebView web;

  /**
   * pi-serve's pin, built into the APK; set once in {@link #onCreate} before anything connects.
   * Null when the build carried none — then no server is trusted.
   */
  private String pin;

  /** Reaches pi-serve from native code, pinned and carrying the app's secret; set in onCreate. */
  private PiServeLink link;

  /**
   * Set when a load was refused because the server could not prove it is pi-serve, so the load
   * error that refusal causes keeps the identity page up instead of the offline page; that error
   * clears it again. Main thread only.
   */
  private boolean identityRefused;

  private ValueCallback<Uri[]> pendingFiles;
  private PermissionRequest pendingMic;
  private final KeyboardHeight keyboardHeight = new KeyboardHeight();
  private String insetScript = ShellInsets.script(new int[] {0, 0});
  private final ExecutorService uploads = Executors.newSingleThreadExecutor();
  private final Mic mic = new Mic();

  /**
   * The token the app page claims and every bridge call must carry; see {@link ShellCapability}.
   */
  private final ShellCapability capability = new ShellCapability(new SecureRandom());

  /** When the test run's current finger went down; MotionEvents of one touch share it. */
  private long benchDownTime;

  /** The test run's frames so far, scaled to sheet cells, and their labels; main thread only. */
  private final List<Bitmap> benchFrames = new ArrayList<>();

  private final List<String> benchLabels = new ArrayList<>();

  /** Frames asked of PixelCopy and not yet back; the run's sheet waits for them. */
  private int benchPending;

  /** The run's sheet upload, held until {@link #benchPending} drains; null when none is waiting. */
  private Runnable benchFinish;

  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    web = new WebView(this);
    web.setBackgroundColor(Color.parseColor(OfflinePage.BACKGROUND));
    web.setHapticFeedbackEnabled(false);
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
      askForFullRefreshRate();
    }
    voteForHighFrameRate();
    pin = builtInPin();
    String secret = clientSecret();
    link = new PiServeLink(pin, secret);
    CookieManager cookies = CookieManager.getInstance();
    cookies.setAcceptCookie(true);
    cookies.setCookie(
        ShellPolicy.HOME, ClientSecret.cookie(secret), set -> web.loadUrl(ShellPolicy.HOME));
  }

  /**
   * @return the pin tools/build-apk.sh built into the APK, or null when it is missing or malformed
   */
  private String builtInPin() {
    try {
      return ServerPin.read(getAssets().open(ServerPin.ASSET));
    } catch (IOException e) {
      return null;
    }
  }

  /**
   * @return the app's secret from its private storage, created and stored there on first use
   */
  private String clientSecret() {
    String stored;
    try {
      stored = ClientSecret.read(openFileInput(ClientSecret.FILE));
    } catch (FileNotFoundException e) {
      stored = null;
    }
    if (stored != null) {
      return stored;
    }
    String fresh = ClientSecret.create(new SecureRandom());
    try (OutputStream out = openFileOutput(ClientSecret.FILE, MODE_PRIVATE)) {
      out.write(fresh.getBytes(StandardCharsets.US_ASCII));
    } catch (IOException e) {
      // Unsaved, the secret lives for this run; the next start pairs again.
    }
    return fresh;
  }

  /**
   * Plays a pulse on the vibration motor: its composition primitive where the motor supports it
   * (Android 11+), else its predefined effect (Android 10+); silent on older phones.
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

  /**
   * Asks for the display's fastest mode at its current resolution (120 Hz on this phone). Without a
   * preference the phone's refresh manager held the app at 60 Hz: frames measured 16.6 ms in the
   * page.
   */
  private void askForFullRefreshRate() {
    Display display = getDisplay();
    if (display == null) {
      return;
    }
    Display.Mode current = display.getMode();
    Display.Mode[] supported = display.getSupportedModes();
    RefreshRate.Mode[] modes = new RefreshRate.Mode[supported.length];
    for (int i = 0; i < supported.length; i++) {
      Display.Mode mode = supported[i];
      modes[i] =
          new RefreshRate.Mode(
              mode.getModeId(),
              mode.getPhysicalWidth(),
              mode.getPhysicalHeight(),
              mode.getRefreshRate());
    }
    int fastest =
        RefreshRate.fastestModeAt(modes, current.getPhysicalWidth(), current.getPhysicalHeight());
    if (fastest == RefreshRate.NO_PREFERENCE) {
      return;
    }
    WindowManager.LayoutParams params = getWindow().getAttributes();
    params.preferredDisplayModeId = fastest;
    getWindow().setAttributes(params);
  }

  /**
   * Has the WebView vote for the high frame-rate category (Android 15+), so the display runs at
   * full rate while the page draws. The shell builds against API 34, so the call is reflective;
   * where the API is missing nothing changes.
   */
  private void voteForHighFrameRate() {
    if (!RefreshRate.votesHighCategory(Build.VERSION.SDK_INT)) {
      return;
    }
    try {
      float high = View.class.getField(RefreshRate.HIGH_CATEGORY_FIELD).getFloat(null);
      View.class.getMethod("setRequestedFrameRate", float.class).invoke(web, high);
    } catch (ReflectiveOperationException e) {
      return;
    }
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
    mic.shutdown();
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
  public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
    super.onRequestPermissionsResult(code, permissions, results);
    if (code != ASK_MIC) {
      return;
    }
    PermissionRequest request = pendingMic;
    pendingMic = null;
    if (request == null) {
      return;
    }
    if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
      request.grant(request.getResources());
    } else {
      request.deny();
    }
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
    public void onPageStarted(WebView view, String url, Bitmap favicon) {
      capability.pageStarted(url);
    }

    @Override
    public void onPageFinished(WebView view, String url) {
      view.evaluateJavascript(insetScript, null);
    }

    /**
     * pi-serve's certificate is self-signed, so every load reaches here once per certificate. The
     * load goes on only when the server's key matches the built-in pin; the TLS handshake already
     * proved the server holds that key's private half. Anything else is refused and the identity
     * page explains why. Reading the certificate needs Android 10; older phones refuse.
     */
    @Override
    public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
      X509Certificate cert =
          Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
              ? error.getCertificate().getX509Certificate()
              : null;
      if (ShellPolicy.staysInShell(error.getUrl()) && ServerPin.matches(cert, pin)) {
        identityRefused = false;
        handler.proceed();
        return;
      }
      handler.cancel();
      identityRefused = true;
      view.loadDataWithBaseURL(null, IdentityPage.html(), "text/html", "utf-8", null);
    }

    @Override
    public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
      if (!request.isForMainFrame()) {
        return;
      }
      if (identityRefused) {
        identityRefused = false;
        return;
      }
      view.loadDataWithBaseURL(null, OfflinePage.html(), "text/html", "utf-8", null);
    }
  }

  /**
   * Native services for the web layer, exposed as {@code window.PiChatShell}. Only pi-serve pages
   * load in this WebView; every other url is handed to the system by {@link ShellClient}. Android
   * injects the object into every frame, so each method but {@link #claim} answers only calls that
   * carry the app page's capability ({@link ShellCapability}).
   */
  private final class ShellBridge {
    /**
     * Hands the app page its capability token, once per page load; called from the WebView's binder
     * thread. Every other method refuses a call that does not carry it.
     *
     * @return the token for the app page's first call; null for any later call or other page
     */
    @JavascriptInterface
    public String claim() {
      return capability.claim();
    }

    /**
     * Puts text on the system clipboard; called from the WebView's binder thread. The page's own
     * clipboard refuses writes that do not follow a tap, and a long press copies its pick while the
     * finger is still down.
     *
     * @param token the app page's capability, from {@link #claim}
     * @param text what to copy; null copies nothing
     */
    @JavascriptInterface
    public void copy(String token, String text) {
      if (!capability.admits(token)) {
        return;
      }
      if (text == null) {
        return;
      }
      runOnUiThread(
          () -> {
            ClipboardManager clipboard = getSystemService(ClipboardManager.class);
            if (clipboard != null) {
              clipboard.setPrimaryClip(ClipData.newPlainText("PiChat", text));
            }
          });
    }

    /**
     * Plays system haptic feedback; called from the WebView's binder thread.
     *
     * @param token the app page's capability, from {@link #claim}
     * @param kind a {@link Haptics} kind; unknown kinds are ignored
     */
    @JavascriptInterface
    public void haptic(String token, String kind) {
      if (!capability.admits(token)) {
        return;
      }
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
     * Hides or shows the status bar for the full-screen photo viewer; called from the WebView's
     * binder thread. Swiping from the top still reveals the shade transiently.
     *
     * @param token the app page's capability, from {@link #claim}
     * @param on true to hide the status bar
     */
    @JavascriptInterface
    public void immersive(String token, boolean on) {
      if (!capability.admits(token)) {
        return;
      }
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
     * @param token the app page's capability, from {@link #claim}
     * @param id the capture request's id; anything but a pi-serve id is ignored
     */
    @JavascriptInterface
    public void capture(String token, String id) {
      if (!capability.admits(token)) {
        return;
      }
      if (ScreenCapture.isCaptureId(id)) {
        web.post(() -> copyWindow(id));
      }
    }

    /**
     * Starts dictation: the microphone records raw pcm and streams it to pi-serve; called from the
     * WebView's binder thread.
     *
     * @return why the mic refused ({@code "denied"} without the runtime permission, {@code "busy"}
     *     when the device would not open), or {@code null} when it is recording
     * @param token the app page's capability, from {@link #claim}
     */
    @JavascriptInterface
    public String micStart(String token) {
      if (!capability.admits(token)) {
        return "refused";
      }
      return mic.start(ShellPolicy.HOME + "api/voice/audio", link);
    }

    /**
     * Stops dictation and blocks until the recording's tail has reached pi-serve; called from the
     * WebView's binder thread.
     *
     * @param token the app page's capability, from {@link #claim}
     */
    @JavascriptInterface
    public void micStop(String token) {
      if (!capability.admits(token)) {
        return;
      }
      mic.stop();
    }

    /**
     * The mic's current loudness, 0..1, for the composer's waveform; called from the WebView's
     * binder thread.
     *
     * @return the last chunk's loudness, or 0 when not recording
     * @param token the app page's capability, from {@link #claim}
     */
    @JavascriptInterface
    public double micLevel(String token) {
      if (!capability.admits(token)) {
        return 0;
      }
      return mic.level();
    }

    /**
     * Puts a finger on, moves it across, or lifts it from the WebView for a test run: a real
     * MotionEvent through Android's input path to the page; called from the WebView's binder
     * thread.
     *
     * @param token the app page's capability, from {@link #claim}
     * @param kind {@code down}, {@code move} or {@code up}; anything else is ignored
     * @param x css px from the WebView's left
     * @param y css px from the WebView's top
     */
    @JavascriptInterface
    public void touch(String token, String kind, float x, float y) {
      if (!capability.admits(token)) {
        return;
      }
      int action = Bench.actionFor(kind);
      if (action != Bench.NO_ACTION) {
        web.post(() -> dispatchFinger(action, x, y));
      }
    }

    /**
     * Keeps a frame of the window for the test run's contact sheet; called from the WebView's
     * binder thread.
     *
     * @param token the app page's capability, from {@link #claim}
     * @param label what the sheet prints under the frame
     */
    @JavascriptInterface
    public void frame(String token, String label) {
      if (!capability.admits(token)) {
        return;
      }
      web.post(() -> keepFrame(label == null ? "" : label));
    }

    /**
     * Posts the test run's contact sheet to pi-serve once every frame is in, then calls {@code
     * window.piChatBenchDone(id)}; called from the WebView's binder thread.
     *
     * @param token the app page's capability, from {@link #claim}
     * @param id the run's id; anything but a pi-serve id is ignored
     */
    @JavascriptInterface
    public void benchDone(String token, String id) {
      if (!capability.admits(token)) {
        return;
      }
      if (ScreenCapture.isCaptureId(id)) {
        web.post(
            () -> {
              benchFinish = () -> finishBench(id);
              if (benchPending == 0) {
                runBenchFinish();
              }
            });
      }
    }
  }

  /** Sends one finger event into the WebView; main thread. */
  private void dispatchFinger(int action, float x, float y) {
    long now = SystemClock.uptimeMillis();
    if (action == MotionEvent.ACTION_DOWN) {
      benchDownTime = now;
    }
    float density = getResources().getDisplayMetrics().density;
    MotionEvent.PointerProperties finger = new MotionEvent.PointerProperties();
    finger.id = 0;
    finger.toolType = MotionEvent.TOOL_TYPE_FINGER;
    MotionEvent.PointerCoords at = new MotionEvent.PointerCoords();
    at.x = Bench.toPixels(x, density);
    at.y = Bench.toPixels(y, density);
    at.pressure = 1f;
    at.size = 1f;
    MotionEvent event =
        MotionEvent.obtain(
            benchDownTime,
            now,
            action,
            1,
            new MotionEvent.PointerProperties[] {finger},
            new MotionEvent.PointerCoords[] {at},
            0,
            0,
            1f,
            1f,
            0,
            0,
            InputDevice.SOURCE_TOUCHSCREEN,
            0);
    web.dispatchTouchEvent(event);
    event.recycle();
  }

  /** Copies the window into a sheet-cell-sized frame for the running test; main thread. */
  private void keepFrame(String label) {
    View decor = getWindow().getDecorView();
    int width = decor.getWidth();
    int height = decor.getHeight();
    if (width <= 0 || height <= 0 || !BenchSheet.keeps(benchFrames.size() + benchPending)) {
      return;
    }
    Bitmap bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
    benchPending++;
    PixelCopy.request(
        getWindow(),
        bitmap,
        result -> {
          benchPending--;
          if (result == PixelCopy.SUCCESS) {
            benchFrames.add(
                Bitmap.createScaledBitmap(
                    bitmap, BenchSheet.CELL_WIDTH, BenchSheet.cellHeight(width, height), true));
            benchLabels.add(label);
          }
          bitmap.recycle();
          if (benchPending == 0) {
            runBenchFinish();
          }
        },
        new Handler(Looper.getMainLooper()));
  }

  /** Runs the waiting sheet upload, if any; main thread. */
  private void runBenchFinish() {
    Runnable finish = benchFinish;
    benchFinish = null;
    if (finish != null) {
      finish.run();
    }
  }

  /** Hands the run's frames to the upload thread and starts the next run empty; main thread. */
  private void finishBench(String id) {
    List<Bitmap> frames = new ArrayList<>(benchFrames);
    List<String> labels = new ArrayList<>(benchLabels);
    benchFrames.clear();
    benchLabels.clear();
    uploads.execute(() -> uploadSheet(id, frames, labels));
  }

  /**
   * Draws the frames onto one contact sheet and posts it to pi-serve (an empty body when the run
   * took none), then tells the page; runs on the upload thread.
   */
  private void uploadSheet(String id, List<Bitmap> frames, List<String> labels) {
    byte[] body = new byte[0];
    if (!frames.isEmpty()) {
      Bitmap first = frames.get(0);
      int[] size = BenchSheet.size(frames.size(), first.getWidth(), first.getHeight());
      Bitmap sheet = Bitmap.createBitmap(size[0], size[1], Bitmap.Config.ARGB_8888);
      Canvas canvas = new Canvas(sheet);
      canvas.drawColor(Color.parseColor("#262626"));
      Paint text = new Paint(Paint.ANTI_ALIAS_FLAG);
      text.setColor(Color.parseColor("#adadad"));
      text.setTextSize(20f);
      for (int i = 0; i < frames.size(); i++) {
        Bitmap frame = frames.get(i);
        int[] origin = BenchSheet.cellOrigin(i, first.getWidth(), first.getHeight());
        canvas.drawBitmap(
            frame,
            null,
            new Rect(
                origin[0], origin[1], origin[0] + frame.getWidth(), origin[1] + frame.getHeight()),
            null);
        canvas.drawText(labels.get(i), origin[0], origin[1] + frame.getHeight() + 24f, text);
        frame.recycle();
      }
      ByteArrayOutputStream png = new ByteArrayOutputStream();
      sheet.compress(Bitmap.CompressFormat.PNG, 100, png);
      sheet.recycle();
      body = png.toByteArray();
    }
    try {
      HttpsURLConnection connection = link.open(Bench.framesUrl(id));
      connection.setRequestMethod("POST");
      connection.setDoOutput(true);
      connection.setRequestProperty("Content-Type", "image/png");
      connection.setFixedLengthStreamingMode(body.length);
      try (OutputStream out = connection.getOutputStream()) {
        out.write(body);
      }
      connection.getResponseCode();
      connection.disconnect();
    } catch (IOException e) {
      // pi-serve times the run out.
    }
    web.post(() -> web.evaluateJavascript(Bench.doneScript(id), null));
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
      HttpsURLConnection connection = link.open(ScreenCapture.uploadUrl(id));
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
    public void onPermissionRequest(PermissionRequest request) {
      boolean granted =
          checkSelfPermission(Manifest.permission.RECORD_AUDIO)
              == PackageManager.PERMISSION_GRANTED;
      switch (MicPermission.decide(request.getResources(), granted)) {
        case GRANT -> request.grant(request.getResources());
        case DENY -> request.deny();
        case ASK -> {
          if (pendingMic != null) {
            pendingMic.deny();
          }
          pendingMic = request;
          requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, ASK_MIC);
        }
      }
    }

    @Override
    public void onPermissionRequestCanceled(PermissionRequest request) {
      if (pendingMic == request) {
        pendingMic = null;
      }
      request.deny();
    }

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
