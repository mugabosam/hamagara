package rw.hamagara.hamagara

import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private var callAudio: CallAudio? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val audio = CallAudio(applicationContext)
        callAudio = audio
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, CallAudio.CHANNEL).setMethodCallHandler(audio)
    }

    override fun onDestroy() {
        callAudio?.release()
        callAudio = null
        super.onDestroy()
    }
}
