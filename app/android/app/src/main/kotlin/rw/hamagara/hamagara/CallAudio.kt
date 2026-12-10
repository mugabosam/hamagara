package rw.hamagara.hamagara

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.util.Locale

/**
 * The sound of a Hamagara call, the way a phone call sounds: Hamagara's voice comes out of the
 * earpiece (or the loudspeaker when you switch it on), other audio pauses, and the screen turns
 * off while the phone is at your ear.
 */
class CallAudio(private val context: Context) : MethodChannel.MethodCallHandler {
    companion object {
        const val CHANNEL = "hamagara/call_audio"
        private const val MAX_CALL_MS = 60 * 60 * 1000L
    }

    private val main = Handler(Looper.getMainLooper())
    private val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager

    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private val waitingForTts = mutableListOf<() -> Unit>()
    private val speaking = mutableMapOf<String, MethodChannel.Result>()
    private var nextUtterance = 0

    private var active = false
    private var speaker = false
    private var focus: AudioFocusRequest? = null
    private var proximity: PowerManager.WakeLock? = null

    private val voice: AudioAttributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "start" -> {
                start(call.argument<Boolean>("speaker") ?: false)
                result.success(null)
            }
            "setSpeaker" -> {
                setSpeaker(call.argument<Boolean>("on") ?: false)
                result.success(null)
            }
            "speak" -> speak(
                call.argument<String>("text") ?: "",
                call.argument<String>("language"),
                call.argument<Double>("rate"),
                result,
            )
            "stop" -> {
                stopSpeaking()
                result.success(null)
            }
            "end" -> {
                end()
                result.success(null)
            }
            else -> result.notImplemented()
        }
    }

    private fun start(speakerOn: Boolean) {
        active = true
        audio.mode = AudioManager.MODE_IN_COMMUNICATION
        requestFocus()
        setSpeaker(speakerOn)
    }

    private fun setSpeaker(on: Boolean) {
        speaker = on
        if (Build.VERSION.SDK_INT >= 31) {
            if (on) {
                audio.availableCommunicationDevices
                    .firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
                    ?.let { audio.setCommunicationDevice(it) }
            } else {
                // The earpiece, or a headset if one is connected.
                audio.clearCommunicationDevice()
            }
        } else {
            setSpeakerphoneLegacy(on)
        }
        updateProximity()
    }

    @Suppress("DEPRECATION")
    private fun setSpeakerphoneLegacy(on: Boolean) {
        audio.isSpeakerphoneOn = on
    }

    /** Speaks [text] and answers true when it has been said, false if it was cut off or failed. */
    private fun speak(text: String, language: String?, rate: Double?, result: MethodChannel.Result) {
        withTts {
            val engine = tts
            if (!ttsReady || engine == null) {
                result.success(false)
                return@withTts
            }
            language?.let { engine.language = Locale.forLanguageTag(it) }
            rate?.let { engine.setSpeechRate(it.toFloat()) }
            val id = "u${nextUtterance++}"
            speaking[id] = result
            if (engine.speak(text, TextToSpeech.QUEUE_FLUSH, Bundle(), id) != TextToSpeech.SUCCESS) {
                speaking.remove(id)?.success(false)
            }
        }
    }

    private fun stopSpeaking() {
        tts?.stop()
        val cut = speaking.values.toList()
        speaking.clear()
        cut.forEach { it.success(false) }
    }

    fun end() {
        stopSpeaking()
        active = false
        speaker = false
        if (Build.VERSION.SDK_INT >= 31) audio.clearCommunicationDevice() else setSpeakerphoneLegacy(false)
        audio.mode = AudioManager.MODE_NORMAL
        abandonFocus()
        updateProximity()
    }

    fun release() {
        end()
        tts?.shutdown()
        tts = null
        ttsReady = false
    }

    private fun withTts(action: () -> Unit) {
        if (ttsReady) return action()
        waitingForTts.add(action)
        if (tts != null) return
        tts = TextToSpeech(context) { status ->
            main.post {
                ttsReady = status == TextToSpeech.SUCCESS
                if (ttsReady) {
                    tts?.setAudioAttributes(voice)
                    tts?.setOnUtteranceProgressListener(progress)
                } else {
                    tts?.shutdown()
                    tts = null
                }
                val actions = waitingForTts.toList()
                waitingForTts.clear()
                actions.forEach { it() }
            }
        }
    }

    private val progress = object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {}

        override fun onDone(utteranceId: String?) = finish(utteranceId, true)

        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) = finish(utteranceId, false)

        override fun onError(utteranceId: String?, errorCode: Int) = finish(utteranceId, false)

        override fun onStop(utteranceId: String?, interrupted: Boolean) = finish(utteranceId, false)
    }

    private fun finish(utteranceId: String?, said: Boolean) {
        main.post { utteranceId?.let { speaking.remove(it) }?.success(said) }
    }

    private fun requestFocus() {
        if (Build.VERSION.SDK_INT >= 26) {
            val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(voice).build()
            focus = request
            audio.requestAudioFocus(request)
        } else {
            requestFocusLegacy()
        }
    }

    @Suppress("DEPRECATION")
    private fun requestFocusLegacy() {
        audio.requestAudioFocus(null, AudioManager.STREAM_VOICE_CALL, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
    }

    @Suppress("DEPRECATION")
    private fun abandonFocus() {
        if (Build.VERSION.SDK_INT >= 26) {
            focus?.let { audio.abandonAudioFocusRequest(it) }
            focus = null
        } else {
            audio.abandonAudioFocus(null)
        }
    }

    /** Screen off at the ear, as on a phone call; not while the loudspeaker is on. */
    private fun updateProximity() {
        val wanted = active && !speaker
        if (wanted && proximity == null && power.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) {
            proximity = power.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "hamagara:call").also { it.acquire(MAX_CALL_MS) }
        } else if (!wanted) {
            proximity?.let { if (it.isHeld) it.release() }
            proximity = null
        }
    }
}
