package dev.pirc.shell;

import android.app.Activity;
import android.os.Bundle;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * The phone app's shell: a full-screen WebView loading the app's UI from the APK assets, with
 * small Java bridges for the device boundaries (decision 2026-12-19, PLAN.md). Spike scope: prove
 * the no-Gradle build and the JavaScript-to-Java path; insets, haptics, storage and mic arrive
 * with their slices.
 */
public final class MainActivity extends Activity {
  /** The logcat tag the shell logs under; scripts assert on it after launch. */
  public static final String TAG = "pirc";

  private WebView web;

  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    web = new WebView(this);
    WebSettings settings = web.getSettings();
    settings.setJavaScriptEnabled(true);
    settings.setDomStorageEnabled(true);
    web.setWebViewClient(new WebViewClient());
    web.addJavascriptInterface(new Bridge(), "shellBridge");
    setContentView(web);
    web.loadUrl("file:///android_asset/index.html");
  }

  @Override
  protected void onDestroy() {
    if (web != null) {
      web.destroy();
      web = null;
    }
    super.onDestroy();
  }

  /** The JavaScript-to-Java boundary; every method must be small, validated, and documented. */
  public final class Bridge {
    /** Called by the page once its UI booted; proves the bridge path end to end. */
    @JavascriptInterface
    public void ready(String version) {
      Log.i(TAG, "ready " + version);
    }
  }
}
