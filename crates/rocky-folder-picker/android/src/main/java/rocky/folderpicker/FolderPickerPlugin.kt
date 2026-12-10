package rocky.folderpicker

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.os.storage.StorageManager
import android.provider.DocumentsContract
import androidx.activity.result.ActivityResult
import app.tauri.Logger
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

/**
 * The system's folder picker (SAF), as a native filesystem path.
 *
 * Rust invokes [pickFolder]; this opens the document-tree picker, keeps the
 * URI grant, and resolves the chosen tree to a real path under `/storage`.
 * The grant is what makes that path readable: Android's FUSE layer honors
 * the app's own URI permissions, so no storage permission is needed.
 */
@TauriPlugin
class FolderPickerPlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun pickFolder(invoke: Invoke) {
    try {
      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
      startActivityForResult(invoke, intent, "pickFolderResult")
    } catch (ex: Exception) {
      val message = ex.message ?: "Failed to open the folder picker"
      Logger.error(message)
      invoke.reject(message)
    }
  }

  @ActivityCallback
  fun pickFolderResult(invoke: Invoke, result: ActivityResult) {
    try {
      when (result.resultCode) {
        Activity.RESULT_OK -> {
          val uri = result.data?.data
          if (uri == null) {
            invoke.reject("The folder picker did not return a folder")
            return
          }
          // Keep the grant after the picker closes, so the vault's files stay
          // reachable (and across restarts).
          activity.contentResolver.takePersistableUriPermission(
            uri,
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
          )
          val path = resolvePath(uri)
          if (path == null) {
            invoke.reject(
              "That folder is not on this device's storage. Cloud folders can't be used as a vault; pick a folder on the device."
            )
            return
          }
          val callResult = JSObject()
          callResult.put("path", path)
          invoke.resolve(callResult)
        }
        Activity.RESULT_CANCELED -> {
          // A cancel is an answer, not a failure: the user chose no folder.
          val callResult = JSObject()
          callResult.put("canceled", true)
          invoke.resolve(callResult)
        }
        else -> invoke.reject("The folder picker failed")
      }
    } catch (ex: Exception) {
      val message = ex.message ?: "Failed to read the folder picker result"
      Logger.error(message)
      invoke.reject(message)
    }
  }

  /**
   * The filesystem path of the picked tree, or null when no storage volume
   * on this device matches it (a cloud provider's folder, for instance).
   */
  private fun resolvePath(uri: Uri): String? {
    val treeId = DocumentsContract.getTreeDocumentId(uri) ?: return null
    val separator = treeId.indexOf(':')
    if (separator < 0) return null
    val volumeId = treeId.substring(0, separator)
    val relativePath = treeId.substring(separator + 1)

    val storageManager = activity.getSystemService(Context.STORAGE_SERVICE) as StorageManager
    for (volume in storageManager.storageVolumes) {
      // contentEquals, not equals: String's member equals takes no ignoreCase,
      // and a null uuid simply matches nothing.
      if (volume.uuid.contentEquals(volumeId, ignoreCase = true)) {
        val directory = volume.directory ?: continue
        val base = directory.absolutePath
        return if (relativePath.isEmpty()) base else "$base/$relativePath"
      }
    }

    // The primary volume is conventionally named "primary", and some devices
    // report no uuid for it; its path is always the external storage root.
    if (volumeId.contentEquals("primary", ignoreCase = true)) {
      val base = Environment.getExternalStorageDirectory().absolutePath
      return if (relativePath.isEmpty()) base else "$base/$relativePath"
    }
    return null
  }
}
