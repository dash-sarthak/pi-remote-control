package pitalk;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.KeyEvent;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/** Full-screen WebView onto pi-serve; all product behavior lives in the web layer. */
public final class ShellActivity extends Activity {
  private static final int PICK_FILES = 1;

  private WebView web;
  private ValueCallback<Uri[]> pendingFiles;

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
    setContentView(web);
    web.loadUrl(ShellPolicy.HOME);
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

  /** Back leaves the app running in the background, like a native chat app; runs keep going. */
  @Override
  public boolean onKeyDown(int keyCode, KeyEvent event) {
    if (keyCode == KeyEvent.KEYCODE_BACK) {
      moveTaskToBack(true);
      return true;
    }
    return super.onKeyDown(keyCode, event);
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
        startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
      } catch (ActivityNotFoundException e) {
        return true;
      }
      return true;
    }

    @Override
    public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
      if (request.isForMainFrame()) {
        view.loadDataWithBaseURL(null, OfflinePage.html(), "text/html", "utf-8", null);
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
