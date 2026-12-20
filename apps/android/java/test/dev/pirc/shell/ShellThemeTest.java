package dev.pirc.shell;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.File;
import java.nio.file.Files;
import javax.xml.parsers.DocumentBuilderFactory;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NamedNodeMap;
import org.w3c.dom.NodeList;

/**
 * The window behind the page must be PiChat's proven shell theme (its {@code java/res} styles and
 * colors, and its {@code ShellActivity}): a dark, page-colored
 * {@code windowBackground} and {@code colorBackground}, transparent status and navigation bars, no
 * contrast scrims from Android 10 on, and a dark WebView base. The manifest instead shipped bare
 * {@code Theme.Material.Light.NoActionBar}, so the window was white: the keyboard's relayout
 * flashed white below the page before the keyboard slid over it, the bars drew light strips into
 * every dark surface, and the notification shade dimmed a white window. No JVM test can inflate a
 * theme, so these specs read the artifacts the APK build consumes: the XML files and the activity
 * source.
 */
@DisplayName("the window behind the page")
class ShellThemeTest {
  @Test
  @DisplayName("dresses the application in the shell theme")
  void manifest_uses_the_shell_theme() throws Exception {
    Element application = elementOf(parse("AndroidManifest.xml"), "application");
    assertEquals("@style/Shell", attribute(application, "android:theme"));
  }

  @Test
  @DisplayName("paints the window dark with clear bars, as PiChat does")
  void theme_is_pichats_dark_window() throws Exception {
    Element style = styleOf(parse("java/res/values/styles.xml"), "Shell");
    assertEquals("android:Theme.Material.NoActionBar", attribute(style, "parent"));
    assertEquals("@color/background", item(style, "android:windowBackground"));
    assertEquals("@color/background", item(style, "android:colorBackground"));
    assertEquals("@android:color/transparent", item(style, "android:statusBarColor"));
    assertEquals("@android:color/transparent", item(style, "android:navigationBarColor"));
  }

  @Test
  @DisplayName("the window's color is the page's dark well")
  void background_is_the_page_color() throws Exception {
    NodeList colors = parse("java/res/values/colors.xml").getElementsByTagName("color");
    for (int i = 0; i < colors.getLength(); i++) {
      Element color = (Element) colors.item(i);
      if ("background".equals(attribute(color, "name"))) {
        assertEquals("#ff09090b", color.getTextContent().trim());
        return;
      }
    }
    throw new AssertionError("no background color");
  }

  @Test
  @DisplayName("android 10+ draws no contrast scrims over the clear bars")
  void bars_keep_no_contrast_scrim() throws Exception {
    Element style = styleOf(parse("java/res/values-v29/styles.xml"), "Shell");
    assertEquals("false", item(style, "android:enforceStatusBarContrast"));
    assertEquals("false", item(style, "android:enforceNavigationBarContrast"));
  }

  @Test
  @DisplayName("the webview's base color is the page's dark screen, not white")
  void webview_paints_dark_before_the_page_does() throws Exception {
    assertEquals("#161616", PageColors.WEB_BACKGROUND);
    String activity =
        Files.readString(new File("java/src/dev/pirc/shell/MainActivity.java").toPath());
    assertTrue(
        activity.contains("web.setBackgroundColor(Color.parseColor(PageColors.WEB_BACKGROUND));"),
        "MainActivity must paint the WebView's base dark before the page loads");
  }

  private static Document parse(String path) throws Exception {
    return DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(new File(path));
  }

  private static Element elementOf(Document document, String tag) {
    Element element = (Element) document.getElementsByTagName(tag).item(0);
    assertNotNull(element, tag + " missing");
    return element;
  }

  private static Element styleOf(Document document, String name) {
    NodeList styles = document.getElementsByTagName("style");
    for (int i = 0; i < styles.getLength(); i++) {
      Element style = (Element) styles.item(i);
      if (name.equals(attribute(style, "name"))) {
        return style;
      }
    }
    throw new AssertionError("no style " + name);
  }

  private static String attribute(Element element, String name) {
    String value = element.getAttribute(name);
    assertNotNull(value);
    return value;
  }

  private static String item(Element style, String name) {
    NodeList items = style.getElementsByTagName("item");
    for (int i = 0; i < items.getLength(); i++) {
      Element item = (Element) items.item(i);
      if (name.equals(attribute(item, "name"))) {
        return item.getTextContent().trim();
      }
    }
    throw new AssertionError("no item " + name + " in style " + attribute(style, "name"));
  }
}
