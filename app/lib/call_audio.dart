import 'package:flutter/services.dart';

/// The sound of a call, handled on the Android side (CallAudio.kt): Hamagara's voice in the
/// earpiece or on the loudspeaker, and the screen off while the phone is at your ear.
class CallAudio {
  static const _channel = MethodChannel('hamagara/call_audio');

  Future<void> start({bool speaker = false}) => _channel.invokeMethod('start', {'speaker': speaker});

  Future<void> setSpeaker(bool on) => _channel.invokeMethod('setSpeaker', {'on': on});

  /// True once [text] has been said; false if it was cut off or could not be spoken.
  Future<bool> speak(String text) async =>
      await _channel.invokeMethod<bool>('speak', {'text': text, 'language': 'en-US', 'rate': 1.0}) ?? false;

  Future<void> stop() => _channel.invokeMethod('stop');

  Future<void> end() => _channel.invokeMethod('end');
}
