import 'package:flutter/material.dart';

import 'theme.dart';
import 'ui.dart';

/// A question Hamagara is waiting on during a call.
class CallPrompt {
  CallPrompt(this.id, this.text, this.choices, this.listen, this.pin, this.timeoutMs);
  final String id;
  final String text;
  final List<({String key, String label})> choices;
  final bool listen;
  final bool pin;
  final int timeoutMs;
}

/// The in-call screen, laid out like a phone call. All data comes in; all actions go out
/// through callbacks.
class CallView extends StatelessWidget {
  const CallView({
    super.key,
    required this.status,
    required this.caption,
    required this.reply,
    required this.prompt,
    required this.speaking,
    required this.listening,
    required this.heard,
    required this.pinLength,
    required this.muted,
    required this.canListen,
    required this.speaker,
    required this.keypad,
    required this.ended,
    required this.onChoice,
    required this.onDigit,
    required this.onPinBack,
    required this.onPinOk,
    required this.onMute,
    required this.onSpeaker,
    required this.onKeypad,
    required this.onHangUp,
  });

  /// "Calling…", the call's running time, or "Call ended".
  final String status;

  /// What Hamagara is saying now.
  final String caption;

  /// Your last answer, as it was understood.
  final String? reply;
  final CallPrompt? prompt;
  final bool speaking;
  final bool listening;
  final String heard;
  final int pinLength;
  final bool muted;
  final bool canListen;
  final bool speaker;
  final bool keypad;
  final bool ended;
  final ValueChanged<String> onChoice;
  final ValueChanged<String> onDigit;
  final VoidCallback onPinBack;
  final VoidCallback onPinOk;
  final VoidCallback onMute;
  final VoidCallback onSpeaker;
  final VoidCallback onKeypad;
  final VoidCallback onHangUp;

  @override
  Widget build(BuildContext context) {
    final prompt = this.prompt;
    final pin = prompt != null && prompt.pin;
    final showKeypad = pin || (keypad && !ended);
    final choices = prompt?.choices ?? const [];
    final compact = showKeypad || choices.isNotEmpty;
    return Scaffold(
      body: AnnotatedRegion(
        value: paperOverlay,
        child: Paper(
          child: SafeArea(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                SizedBox(height: compact ? 18 : 48),
                _Caller(status: status, speaking: speaking && !ended, compact: compact),
                Expanded(
                  child: _Caption(caption: caption, reply: reply, listening: listening, heard: heard),
                ),
                if (showKeypad)
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 32),
                    child: _Keypad(pin: pin, pinLength: pinLength, onDigit: onDigit, onBack: onPinBack, onOk: onPinOk),
                  )
                else if (choices.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    child: _Menu(choices: choices, onChoice: onChoice),
                  ),
                const SizedBox(height: 20),
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                  children: [
                    _Toggle(
                      icon: muted ? Icons.mic_off_rounded : Icons.mic_none_rounded,
                      label: 'Mute',
                      on: muted,
                      onTap: canListen && !ended ? onMute : null,
                    ),
                    _Toggle(icon: Icons.dialpad_rounded, label: 'Keypad', on: showKeypad, onTap: pin || ended ? null : onKeypad),
                    _Toggle(icon: Icons.volume_up_rounded, label: 'Speaker', on: speaker, onTap: ended ? null : onSpeaker),
                  ],
                ),
                const SizedBox(height: 24),
                Center(child: _EndButton(onTap: ended ? null : onHangUp)),
                const SizedBox(height: 24),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _Caller extends StatelessWidget {
  const _Caller({required this.status, required this.speaking, required this.compact});

  final String status;
  final bool speaking;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        _Avatar(size: compact ? 64 : 96, speaking: speaking),
        SizedBox(height: compact ? 10 : 18),
        AnimatedDefaultTextStyle(
          duration: const Duration(milliseconds: 250),
          curve: ease,
          style: Txt.display(compact ? 24 : 32, shadow: compact ? 2 : 3),
          child: const Text('Hamagara'),
        ),
        const SizedBox(height: 6),
        Text(
          status,
          style: const TextStyle(
            fontFamily: Fonts.mono,
            fontSize: 15,
            color: Palette.ink2,
            fontFeatures: [FontFeature.tabularFigures()],
          ),
        ),
      ],
    );
  }
}

/// Hamagara's mark; rings ripple out from it while it is talking.
class _Avatar extends StatefulWidget {
  const _Avatar({required this.size, required this.speaking});

  final double size;
  final bool speaking;

  @override
  State<_Avatar> createState() => _AvatarState();
}

class _AvatarState extends State<_Avatar> with SingleTickerProviderStateMixin {
  late final AnimationController _ripple = AnimationController(vsync: this, duration: const Duration(milliseconds: 1400));

  @override
  void initState() {
    super.initState();
    if (widget.speaking) _ripple.repeat();
  }

  @override
  void didUpdateWidget(_Avatar old) {
    super.didUpdateWidget(old);
    if (widget.speaking && !_ripple.isAnimating) _ripple.repeat();
    if (!widget.speaking && _ripple.isAnimating) {
      _ripple
        ..stop()
        ..value = 0;
    }
  }

  @override
  void dispose() {
    _ripple.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final size = widget.size;
    return SizedBox.square(
      dimension: size * 1.5,
      child: AnimatedBuilder(
        animation: _ripple,
        builder: (context, _) => Stack(
          alignment: Alignment.center,
          children: [
            if (widget.speaking)
              for (final offset in const [0.0, .5])
                Builder(builder: (context) {
                  final t = (_ripple.value + offset) % 1;
                  return Container(
                    width: size * (1 + .5 * t),
                    height: size * (1 + .5 * t),
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      border: Border.all(color: Palette.pink.withValues(alpha: .55 * (1 - t)), width: 2),
                    ),
                  );
                }),
            AnimatedContainer(
              duration: const Duration(milliseconds: 250),
              curve: ease,
              width: size,
              height: size,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: Palette.pink,
                shape: BoxShape.circle,
                border: Border.all(color: Palette.ink, width: 1.5),
                boxShadow: const [BoxShadow(color: Palette.ink, offset: Offset(0, 4))],
              ),
              child: Text(
                'H',
                style: TextStyle(
                  fontFamily: Fonts.logo,
                  fontSize: size * .5,
                  height: 1.25,
                  color: Palette.card,
                  shadows: [Shadow(color: Palette.pinkDeep, offset: Offset(size / 32, size / 32))],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// What Hamagara is saying, as a live caption, and what it heard from you.
class _Caption extends StatelessWidget {
  const _Caption({required this.caption, required this.reply, required this.listening, required this.heard});

  final String caption;
  final String? reply;
  final bool listening;
  final String heard;

  @override
  Widget build(BuildContext context) {
    final reply = this.reply;
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 16),
        child: Column(
          children: [
            AnimatedSwitcher(
              duration: const Duration(milliseconds: 300),
              child: Text(
                caption,
                key: ValueKey(caption),
                textAlign: TextAlign.center,
                style: Txt.body.copyWith(fontSize: 17, height: 1.5),
              ),
            ),
            const SizedBox(height: 16),
            if (listening)
              Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  const _Pulse(child: Icon(Icons.mic_rounded, color: Palette.pink, size: 18)),
                  const SizedBox(width: 8),
                  Flexible(
                    child: heard.isEmpty
                        ? const Kicker('Listening', color: Palette.pinkInk)
                        : Text(heard, textAlign: TextAlign.center, style: Txt.body.copyWith(color: Palette.pinkInk)),
                  ),
                ],
              )
            else if (reply != null)
              Text(reply, textAlign: TextAlign.center, style: Txt.body.copyWith(fontSize: 14, color: Palette.ink2)),
          ],
        ),
      ),
    );
  }
}

/// The options as a numbered menu: tap one, press its number on the keypad, or say it.
class _Menu extends StatelessWidget {
  const _Menu({required this.choices, required this.onChoice});

  final List<({String key, String label})> choices;
  final ValueChanged<String> onChoice;

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        color: Palette.card,
        border: Border.all(color: Palette.line),
        borderRadius: BorderRadius.circular(18),
        boxShadow: cardShadow,
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        children: [
          for (final (i, c) in choices.indexed) ...[
            if (i > 0) const Divider(height: 1, thickness: 1, color: Palette.line),
            _MenuRow(choice: c, onTap: () => onChoice(c.key)),
          ],
        ],
      ),
    );
  }
}

class _MenuRow extends StatefulWidget {
  const _MenuRow({required this.choice, required this.onTap});

  final ({String key, String label}) choice;
  final VoidCallback onTap;

  @override
  State<_MenuRow> createState() => _MenuRowState();
}

class _MenuRowState extends State<_MenuRow> {
  bool _down = false;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTapDown: (_) => setState(() => _down = true),
        onTapUp: (_) => setState(() => _down = false),
        onTapCancel: () => setState(() => _down = false),
        onTap: widget.onTap,
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 120),
          color: _down ? Palette.pinkWash : Palette.card,
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
          child: Row(
            children: [
              Container(
                width: 32,
                height: 32,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: Palette.card,
                  border: Border.all(color: Palette.ink, width: 1.5),
                  boxShadow: const [BoxShadow(color: Palette.ink, offset: Offset(0, 2))],
                ),
                child: Text(widget.choice.key, style: const TextStyle(fontFamily: Fonts.display, fontSize: 15, color: Palette.ink)),
              ),
              const SizedBox(width: 14),
              Expanded(
                child: Text(
                  widget.choice.label,
                  style: const TextStyle(fontFamily: Fonts.mono, fontWeight: FontWeight.w700, fontSize: 14.5, color: Palette.ink),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Fades and shrinks a little, over and over: something is live.
class _Pulse extends StatefulWidget {
  const _Pulse({required this.child});

  final Widget child;

  @override
  State<_Pulse> createState() => _PulseState();
}

class _PulseState extends State<_Pulse> with SingleTickerProviderStateMixin {
  late final AnimationController _controller =
      AnimationController(vsync: this, duration: const Duration(milliseconds: 600))..repeat(reverse: true);

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: _controller,
      child: widget.child,
      builder: (context, child) {
        final t = Curves.easeInOut.transform(_controller.value);
        return Opacity(opacity: 1 - .65 * t, child: Transform.scale(scale: 1 - .12 * t, child: child));
      },
    );
  }
}

/// A round call control with its name under it; ink when switched on.
class _Toggle extends StatelessWidget {
  const _Toggle({required this.icon, required this.label, required this.on, required this.onTap});

  final IconData icon;
  final String label;
  final bool on;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final enabled = onTap != null;
    return Semantics(
      button: true,
      toggled: on,
      enabled: enabled,
      label: label,
      excludeSemantics: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: Opacity(
          opacity: enabled ? 1 : .4,
          child: SizedBox(
            width: 84,
            child: Column(
              children: [
                AnimatedContainer(
                  duration: const Duration(milliseconds: 180),
                  width: 60,
                  height: 60,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: on ? Palette.ink : Palette.card,
                    border: Border.all(color: on ? Palette.ink : Palette.line2, width: 1.5),
                    boxShadow: on ? const [BoxShadow(color: Palette.pink, offset: Offset(0, 3))] : const [],
                  ),
                  child: Icon(icon, size: 26, color: on ? Palette.card : Palette.ink),
                ),
                const SizedBox(height: 8),
                Text(label, style: Txt.label),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _EndButton extends StatefulWidget {
  const _EndButton({required this.onTap});

  final VoidCallback? onTap;

  @override
  State<_EndButton> createState() => _EndButtonState();
}

class _EndButtonState extends State<_EndButton> {
  bool _down = false;

  @override
  Widget build(BuildContext context) {
    final enabled = widget.onTap != null;
    final down = _down && enabled;
    return Semantics(
      button: true,
      enabled: enabled,
      label: 'End call',
      excludeSemantics: true,
      child: GestureDetector(
        onTapDown: enabled ? (_) => setState(() => _down = true) : null,
        onTapUp: enabled ? (_) => setState(() => _down = false) : null,
        onTapCancel: () => setState(() => _down = false),
        onTap: widget.onTap,
        child: Opacity(
          opacity: enabled ? 1 : .45,
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 100),
            curve: ease,
            width: 74,
            height: 74,
            transform: Matrix4.translationValues(0, down ? 3 : 0, 0),
            decoration: BoxDecoration(
              color: Palette.danger,
              shape: BoxShape.circle,
              boxShadow: [BoxShadow(color: Palette.dangerDeep, offset: Offset(0, down ? 1 : 4))],
            ),
            child: const Icon(Icons.call_end_rounded, color: Colors.white, size: 32),
          ),
        ),
      ),
    );
  }
}

/// The phone keypad. For a PIN it shows dots, a delete key and OK; otherwise * and #.
class _Keypad extends StatelessWidget {
  const _Keypad({required this.pin, required this.pinLength, required this.onDigit, required this.onBack, required this.onOk});

  final bool pin;
  final int pinLength;
  final ValueChanged<String> onDigit;
  final VoidCallback onBack;
  final VoidCallback onOk;

  @override
  Widget build(BuildContext context) {
    Widget row(List<Widget> keys) => Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: Row(children: [for (final (i, k) in keys.indexed) ...[if (i > 0) const SizedBox(width: 14), Expanded(child: k)]]),
        );
    Widget digit(String d) => _Key(label: d, onTap: () => onDigit(d));
    return ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 300),
      child: Column(
        children: [
          if (pin) ...[_PinDots(length: pinLength), const SizedBox(height: 12)],
          for (final r in const [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9']]) row([for (final d in r) digit(d)]),
          row(
            pin
                ? [_Key(icon: Icons.backspace_outlined, label: 'Delete', quiet: true, onTap: onBack), digit('0'), _Key(label: 'OK', ok: true, onTap: onOk)]
                : [digit('*'), digit('0'), digit('#')],
          ),
        ],
      ),
    );
  }
}

class _PinDots extends StatelessWidget {
  const _PinDots({required this.length});

  final int length;

  @override
  Widget build(BuildContext context) {
    final count = length < 4 ? 4 : length;
    return SizedBox(
      height: 26,
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          for (var i = 0; i < count; i++)
            AnimatedContainer(
              key: ValueKey(i < length ? 'pin-on-$i' : 'pin-off-$i'),
              duration: const Duration(milliseconds: 150),
              margin: const EdgeInsets.symmetric(horizontal: 7),
              width: i < length ? 16 : 15,
              height: i < length ? 16 : 15,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: i < length ? Palette.pink : Colors.transparent,
                border: Border.all(color: i < length ? Palette.pink : Palette.ink, width: 2),
              ),
            ),
        ],
      ),
    );
  }
}

/// One key, like the Isibo lock screen's keypad.
class _Key extends StatefulWidget {
  const _Key({required this.label, required this.onTap, this.icon, this.ok = false, this.quiet = false});

  final String label;
  final IconData? icon;
  final bool ok;
  final bool quiet;
  final VoidCallback onTap;

  @override
  State<_Key> createState() => _KeyState();
}

class _KeyState extends State<_Key> {
  bool _down = false;

  @override
  Widget build(BuildContext context) {
    final fg = widget.ok ? Palette.card : Palette.ink;
    return Semantics(
      button: true,
      label: widget.label,
      excludeSemantics: widget.icon != null,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTapDown: (_) => setState(() => _down = true),
        onTapUp: (_) => setState(() => _down = false),
        onTapCancel: () => setState(() => _down = false),
        onTap: widget.onTap,
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 80),
          height: 50,
          transform: Matrix4.translationValues(0, _down && !widget.quiet ? 2 : 0, 0),
          decoration: BoxDecoration(
            color: widget.ok ? Palette.ink : (_down ? Palette.pinkWash : (widget.quiet ? Colors.transparent : Palette.card)),
            borderRadius: BorderRadius.circular(25),
            border: widget.quiet ? null : Border.all(color: Palette.ink, width: 1.5),
            boxShadow: widget.quiet ? null : [BoxShadow(color: widget.ok ? Palette.pink : Palette.ink, offset: Offset(0, _down ? 1 : 3))],
          ),
          alignment: Alignment.center,
          child: widget.icon != null
              ? Icon(widget.icon, color: fg, size: 24)
              : Text(widget.label, style: TextStyle(fontFamily: Fonts.display, fontSize: widget.ok ? 17 : 22, color: fg)),
        ),
      ),
    );
  }
}
