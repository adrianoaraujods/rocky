package io.github.adrianoaraujods.rocky

import android.os.Bundle
import android.view.View
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    keepClearOfSystemBarsAndKeyboard(findViewById(android.R.id.content))
  }

  /**
   * Edge to edge (enforced from Android 15), the WebView would draw under the
   * status and navigation bars, and the keyboard would cover the note being
   * edited without the page getting shorter. Padding the content by those
   * insets keeps the app between the bars and shrinks it while the keyboard
   * is up, so the WebView scrolls the caret into view.
   */
  private fun keepClearOfSystemBarsAndKeyboard(content: View) {
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val clear = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or
          WindowInsetsCompat.Type.displayCutout() or
          WindowInsetsCompat.Type.ime()
      )
      view.setPadding(clear.left, clear.top, clear.right, clear.bottom)
      WindowInsetsCompat.CONSUMED
    }
  }
}
