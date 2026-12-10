// Building blocks in the Isibo style: paper with grain, printed buttons that press in,
// index-card tabs, a rubber stamp and etched hills.

import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'theme.dart';

abstract final class Txt {
  static const body = TextStyle(fontFamily: Fonts.mono, fontSize: 14.5, height: 1.5, color: Palette.ink);
  static const small = TextStyle(fontFamily: Fonts.mono, fontSize: 12.5, height: 1.4, color: Palette.ink2);
  static const label = TextStyle(fontFamily: Fonts.mono, fontSize: 12.5, height: 1.3, fontWeight: FontWeight.w700, color: Palette.ink2);
  static const kicker = TextStyle(fontFamily: Fonts.mono, fontSize: 11, height: 1.3, fontWeight: FontWeight.w700, letterSpacing: 1, color: Palette.ink2);
  static const heading = TextStyle(fontFamily: Fonts.display, fontSize: 19, height: 1.15, color: Palette.ink);

  /// Heavy display type with the pink offset shadow.
  static TextStyle display(double size, {double shadow = 3}) => TextStyle(
        fontFamily: Fonts.display,
        fontSize: size,
        height: 1.05,
        color: Palette.ink,
        shadows: [Shadow(color: Palette.pink, offset: Offset(shadow, shadow))],
      );
}

const cardShadow = [
  BoxShadow(color: Color(0x0A3C2814), offset: Offset(0, 1)),
  BoxShadow(color: Color(0x473C2814), offset: Offset(0, 12), blurRadius: 26, spreadRadius: -16),
];

/// Dark status bar icons on paper.
const paperOverlay = SystemUiOverlayStyle(
  statusBarColor: Colors.transparent,
  statusBarIconBrightness: Brightness.dark,
  statusBarBrightness: Brightness.light,
  systemNavigationBarColor: Palette.paper,
  systemNavigationBarIconBrightness: Brightness.dark,
);

// ---------- paper ----------

/// Fills its area with paper and a fine grain, like the Isibo background.
class Paper extends StatelessWidget {
  const Paper({super.key, required this.child, this.color = Palette.paper});

  final Widget child;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return ColoredBox(
      color: color,
      child: Stack(
        fit: StackFit.expand,
        children: [
          const Positioned.fill(child: RepaintBoundary(child: CustomPaint(painter: _Grain()))),
          child,
        ],
      ),
    );
  }
}

class _Grain extends CustomPainter {
  const _Grain();

  static const _tile = 160.0;
  static final _dots = () {
    final random = math.Random(7);
    return List.generate(520, (_) => Offset(random.nextDouble() * _tile, random.nextDouble() * _tile));
  }();
  static final _paint = Paint()
    ..color = const Color(0x1C5C452B)
    ..strokeWidth = 1.2
    ..strokeCap = StrokeCap.round;

  @override
  void paint(Canvas canvas, Size size) {
    for (var y = 0.0; y < size.height; y += _tile) {
      for (var x = 0.0; x < size.width; x += _tile) {
        canvas.save();
        canvas.translate(x, y);
        canvas.drawPoints(ui.PointMode.points, _dots, _paint);
        canvas.restore();
      }
    }
  }

  @override
  bool shouldRepaint(_Grain oldDelegate) => false;
}

// ---------- type ----------

class Wordmark extends StatelessWidget {
  const Wordmark({super.key, this.size = 52});

  final double size;

  @override
  Widget build(BuildContext context) {
    return Text(
      'Hamagara',
      maxLines: 1,
      style: TextStyle(
        fontFamily: Fonts.logo,
        fontSize: size,
        height: 1.1,
        color: Palette.pink,
        shadows: [Shadow(color: Palette.pinkDeep, offset: Offset(size / 18, size / 18))],
      ),
    );
  }
}

/// Small spaced capitals, used as section labels.
class Kicker extends StatelessWidget {
  const Kicker(this.text, {super.key, this.color = Palette.ink2});

  final String text;
  final Color color;

  @override
  Widget build(BuildContext context) =>
      Text(text.toUpperCase(), style: Txt.kicker.copyWith(color: color), maxLines: 1, overflow: TextOverflow.ellipsis);
}

// ---------- buttons ----------

enum Btn { normal, primary, danger, quiet }

/// A printed tile with a solid offset shadow that presses in when tapped.
class PressButton extends StatefulWidget {
  const PressButton(
    this.label, {
    super.key,
    required this.onPressed,
    this.icon,
    this.kind = Btn.normal,
    this.small = false,
    this.expand = false,
  });

  final String label;
  final VoidCallback? onPressed;
  final IconData? icon;
  final Btn kind;
  final bool small;
  final bool expand;

  @override
  State<PressButton> createState() => _PressButtonState();
}

class _PressButtonState extends State<PressButton> {
  bool _down = false;

  void _set(bool down) {
    if (_down != down) setState(() => _down = down);
  }

  @override
  Widget build(BuildContext context) {
    final enabled = widget.onPressed != null;
    final small = widget.small;
    final (bg, fg, border, shadow, depth) = switch (widget.kind) {
      Btn.normal => (Palette.card, Palette.ink, Palette.ink, Palette.ink, small ? 2.0 : 3.0),
      Btn.primary => (Palette.ink, Palette.card, Palette.ink, Palette.pink, small ? 3.0 : 4.0),
      Btn.danger => (Palette.danger, Colors.white, Palette.danger, Palette.dangerDeep, small ? 3.0 : 4.0),
      Btn.quiet => (Colors.transparent, Palette.ink2, Colors.transparent, Colors.transparent, 0.0),
    };
    final down = _down && enabled;
    return Semantics(
      button: true,
      enabled: enabled,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTapDown: enabled ? (_) => _set(true) : null,
        onTapUp: enabled ? (_) => _set(false) : null,
        onTapCancel: () => _set(false),
        onTap: widget.onPressed,
        child: Opacity(
          opacity: enabled ? 1 : .45,
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 100),
            curve: ease,
            height: small ? 42 : 50,
            padding: EdgeInsets.symmetric(horizontal: small ? 13 : 18),
            transform: Matrix4.translationValues(0, down && depth > 0 ? depth - 1 : 0, 0),
            decoration: BoxDecoration(
              color: down && widget.kind == Btn.quiet ? Palette.pinkWash : bg,
              border: Border.all(color: border, width: 1.5),
              borderRadius: BorderRadius.circular(small ? 12 : 14),
              boxShadow: depth > 0 ? [BoxShadow(color: shadow, offset: Offset(0, down ? 1 : depth))] : const [],
            ),
            child: Row(
              mainAxisSize: widget.expand ? MainAxisSize.max : MainAxisSize.min,
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                if (widget.icon != null) ...[
                  Icon(widget.icon, size: small ? 18 : 20, color: fg),
                  const SizedBox(width: 9),
                ],
                Flexible(
                  child: Text(
                    widget.label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontFamily: Fonts.mono, fontWeight: FontWeight.w700, fontSize: small ? 13.5 : 14.5, height: 1.2, color: fg),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// A round outlined icon button, like the Isibo top bar buttons.
class RoundIconButton extends StatefulWidget {
  const RoundIconButton({super.key, required this.icon, required this.tooltip, required this.onPressed});

  final IconData icon;
  final String tooltip;
  final VoidCallback onPressed;

  @override
  State<RoundIconButton> createState() => _RoundIconButtonState();
}

class _RoundIconButtonState extends State<RoundIconButton> {
  bool _down = false;

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      message: widget.tooltip,
      child: GestureDetector(
        onTapDown: (_) => setState(() => _down = true),
        onTapUp: (_) => setState(() => _down = false),
        onTapCancel: () => setState(() => _down = false),
        onTap: widget.onPressed,
        child: AnimatedScale(
          scale: _down ? .92 : 1,
          duration: const Duration(milliseconds: 120),
          curve: ease,
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 150),
            width: 42,
            height: 42,
            decoration: BoxDecoration(
              color: _down ? Palette.pinkWash : Palette.card,
              shape: BoxShape.circle,
              border: Border.all(color: Palette.line2, width: 1.5),
            ),
            child: Icon(widget.icon, size: 21, color: Palette.ink),
          ),
        ),
      ),
    );
  }
}

// ---------- surfaces ----------

class PaperCard extends StatelessWidget {
  const PaperCard({super.key, required this.child, this.padding = const EdgeInsets.fromLTRB(16, 18, 16, 18)});

  final Widget child;
  final EdgeInsets padding;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: padding,
      decoration: BoxDecoration(
        color: Palette.card,
        border: Border.all(color: Palette.line),
        borderRadius: BorderRadius.circular(20),
        boxShadow: cardShadow,
      ),
      child: child,
    );
  }
}

/// A stack of cards with index tabs on top; the chosen card sits in front.
class Deck extends StatelessWidget {
  const Deck({super.key, required this.tabs, required this.selected, required this.onSelect, required this.child});

  final List<({String label, int count})> tabs;
  final int selected;
  final ValueChanged<int> onSelect;
  final Widget child;

  static const _top = 44.0;
  static const _colors = [Palette.tan, Palette.pinkSoft, Palette.sageSoft];

  Widget _row({required bool front}) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.end,
      children: [
        for (var i = 0; i < tabs.length; i++)
          Transform.translate(
            offset: Offset(-8.0 * i, 0),
            child: Visibility(
              visible: front == (i == selected),
              maintainSize: true,
              maintainAnimation: true,
              maintainState: true,
              child: _tab(i),
            ),
          ),
      ],
    );
  }

  Widget _tab(int i) {
    final on = i == selected;
    final tab = tabs[i];
    final label = Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(tab.label.toUpperCase(), style: Txt.kicker.copyWith(fontSize: 11.5, color: Palette.ink)),
        if (tab.count > 0) ...[
          const SizedBox(width: 7),
          Container(
            constraints: const BoxConstraints(minWidth: 20),
            height: 20,
            padding: const EdgeInsets.symmetric(horizontal: 6),
            alignment: Alignment.center,
            decoration: BoxDecoration(color: Palette.pink, borderRadius: BorderRadius.circular(10)),
            child: Text('${tab.count}', style: Txt.kicker.copyWith(fontSize: 11, color: Colors.white, letterSpacing: 0)),
          ),
        ],
      ],
    );
    return Semantics(
      button: true,
      selected: on,
      child: GestureDetector(
        onTap: () => onSelect(i),
        child: Padding(
          // The front tab ends one pixel into the card so it joins it; the others tuck behind.
          padding: EdgeInsets.only(bottom: on ? 4 : 0),
          child: Stack(
            children: [
              Container(
                height: on ? 42 : 38,
                padding: const EdgeInsets.symmetric(horizontal: 16),
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: on ? Palette.card : _colors[i % _colors.length],
                  border: Border.all(color: on ? Palette.line : Palette.line2),
                  borderRadius: const BorderRadius.vertical(top: Radius.circular(13)),
                ),
                child: label,
              ),
              if (on) const Positioned(left: 1, right: 1, bottom: 0, height: 3, child: ColoredBox(color: Palette.card)),
            ],
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Stack(
      clipBehavior: Clip.none,
      children: [
        Positioned(left: 22, right: -8, top: _top - 11, height: 40, child: _sheetBehind(Palette.tan)),
        Positioned(left: 10, right: -4, top: _top - 6, height: 40, child: _sheetBehind(Palette.pinkSoft)),
        _row(front: false),
        Container(
          margin: const EdgeInsets.only(top: _top),
          constraints: const BoxConstraints(minHeight: 220),
          padding: const EdgeInsets.fromLTRB(18, 18, 18, 14),
          decoration: BoxDecoration(
            color: Palette.card,
            border: Border.all(color: Palette.line),
            borderRadius: const BorderRadius.only(
              topRight: Radius.circular(20),
              bottomLeft: Radius.circular(20),
              bottomRight: Radius.circular(20),
            ),
            boxShadow: cardShadow,
          ),
          child: AnimatedSwitcher(
            duration: const Duration(milliseconds: 380),
            switchInCurve: ease,
            layoutBuilder: (current, previous) => Stack(alignment: Alignment.topLeft, children: [...previous, ?current]),
            transitionBuilder: (child, animation) => FadeTransition(
              opacity: animation,
              child: AnimatedBuilder(
                animation: animation,
                child: child,
                builder: (context, child) => Transform(
                  transform: Matrix4.translationValues(0, 14 * (1 - animation.value), 0)..rotateZ(-.01 * (1 - animation.value)),
                  child: child,
                ),
              ),
            ),
            child: KeyedSubtree(key: ValueKey(selected), child: child),
          ),
        ),
        _row(front: true),
      ],
    );
  }

  static Widget _sheetBehind(Color color) => DecoratedBox(
        decoration: BoxDecoration(
          color: color,
          border: Border.all(color: Palette.line2),
          borderRadius: BorderRadius.circular(14),
        ),
      );
}

// ---------- controls ----------

/// Two or more options in a tray; the chosen one is ink with a pink edge.
class Seg<T> extends StatelessWidget {
  const Seg({super.key, required this.options, required this.value, required this.onChanged});

  final List<({T value, String label, IconData icon})> options;
  final T value;
  final ValueChanged<T>? onChanged;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(4),
      decoration: BoxDecoration(
        color: Palette.card2,
        border: Border.all(color: Palette.line2, width: 1.5),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Row(
        children: [
          for (final (i, o) in options.indexed) ...[
            if (i > 0) const SizedBox(width: 4),
            Expanded(child: _option(o)),
          ],
        ],
      ),
    );
  }

  Widget _option(({T value, String label, IconData icon}) o) {
    final on = o.value == value;
    final color = on ? Palette.card : Palette.ink2;
    return Semantics(
      button: true,
      selected: on,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onChanged == null ? null : () => onChanged!(o.value),
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 180),
          height: 42,
          decoration: BoxDecoration(
            color: on ? Palette.ink : Palette.ink.withValues(alpha: 0),
            borderRadius: BorderRadius.circular(10),
            boxShadow: [BoxShadow(color: on ? Palette.pink : Palette.pink.withValues(alpha: 0), offset: const Offset(0, 2))],
          ),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(o.icon, size: 18, color: color),
              const SizedBox(width: 8),
              Flexible(
                child: Text(
                  o.label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontFamily: Fonts.mono, fontWeight: FontWeight.w700, fontSize: 14, color: color),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

enum Tone { pink, warn, ok, mute, danger }

({Color bg, Color fg, Color border}) _tone(Tone tone) => switch (tone) {
      Tone.pink => (bg: Palette.pinkWash, fg: Palette.pinkInk, border: Palette.pinkSoft),
      Tone.warn => (bg: Palette.warnSoft, fg: Palette.warn, border: const Color(0xFFECD6A4)),
      Tone.ok => (bg: Palette.sageSoft, fg: Palette.sageInk, border: const Color(0xFFCBD6BF)),
      Tone.mute => (bg: Palette.card2, fg: Palette.ink2, border: Palette.line),
      Tone.danger => (bg: Palette.dangerSoft, fg: Palette.danger, border: const Color(0xFFE9C7BF)),
    };

class Tag extends StatelessWidget {
  const Tag(this.text, {super.key, this.tone = Tone.pink});

  final String text;
  final Tone tone;

  @override
  Widget build(BuildContext context) {
    final c = _tone(tone);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
      decoration: BoxDecoration(color: c.bg, border: Border.all(color: c.border), borderRadius: BorderRadius.circular(11)),
      child: Text(text, style: TextStyle(fontFamily: Fonts.mono, fontWeight: FontWeight.w700, fontSize: 11.5, height: 1.3, color: c.fg)),
    );
  }
}

/// A line of status across the page: a warning or an error.
class Notice extends StatelessWidget {
  const Notice(this.text, {super.key, required this.icon, this.tone = Tone.warn});

  final String text;
  final IconData icon;
  final Tone tone;

  @override
  Widget build(BuildContext context) {
    final c = _tone(tone);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13),
      decoration: BoxDecoration(color: c.bg, border: Border.all(color: c.border), borderRadius: BorderRadius.circular(14)),
      child: Row(
        children: [
          Icon(icon, size: 20, color: c.fg),
          const SizedBox(width: 12),
          Expanded(child: Text(text, style: TextStyle(fontFamily: Fonts.mono, fontSize: 13.5, height: 1.4, color: c.fg))),
        ],
      ),
    );
  }
}

/// A labelled text box. No hints: the label says what goes in.
class Field extends StatelessWidget {
  const Field({
    super.key,
    required this.controller,
    this.label,
    this.obscure = false,
    this.digits = false,
    this.maxLength,
    this.keyboard,
    this.autofocus = false,
    this.maxLines = 1,
    this.onSubmitted,
  });

  final TextEditingController controller;
  final String? label;
  final bool obscure;
  final bool digits;
  final int? maxLength;
  final TextInputType? keyboard;
  final bool autofocus;
  final int maxLines;
  final ValueChanged<String>? onSubmitted;

  static OutlineInputBorder _border(Color color) =>
      OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide(color: color, width: 1.5));

  @override
  Widget build(BuildContext context) {
    final field = TextField(
      controller: controller,
      obscureText: obscure,
      autofocus: autofocus,
      autocorrect: false,
      enableSuggestions: !obscure,
      keyboardType: digits ? TextInputType.number : keyboard,
      minLines: 1,
      maxLines: obscure ? 1 : maxLines,
      onSubmitted: onSubmitted,
      inputFormatters: [
        if (digits) FilteringTextInputFormatter.digitsOnly,
        if (maxLength != null) LengthLimitingTextInputFormatter(maxLength),
      ],
      cursorColor: Palette.pinkInk,
      style: TextStyle(fontFamily: Fonts.mono, fontSize: 16, height: 1.35, color: Palette.ink, letterSpacing: obscure && digits ? 6 : null),
      decoration: InputDecoration(
        isDense: true,
        filled: true,
        fillColor: Palette.card,
        contentPadding: const EdgeInsets.symmetric(horizontal: 13, vertical: 14),
        border: _border(Palette.line2),
        enabledBorder: _border(Palette.line2),
        focusedBorder: _border(Palette.ink),
      ),
    );
    final label = this.label;
    if (label == null) return field;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(label, style: Txt.label),
        const SizedBox(height: 7),
        Semantics(label: label, child: field),
      ],
    );
  }
}

// ---------- feedback ----------

/// A dark pill at the bottom with a pink edge.
void showToast(BuildContext context, String text, {bool error = false}) {
  final messenger = ScaffoldMessenger.of(context);
  messenger.hideCurrentSnackBar();
  messenger.showSnackBar(
    SnackBar(
      backgroundColor: Colors.transparent,
      elevation: 0,
      padding: EdgeInsets.zero,
      margin: const EdgeInsets.fromLTRB(16, 0, 16, 20),
      duration: const Duration(seconds: 3),
      content: Container(
        padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 13),
        decoration: BoxDecoration(
          color: error ? Palette.danger : Palette.ink,
          borderRadius: BorderRadius.circular(16),
          boxShadow: [BoxShadow(color: error ? Palette.dangerDeep : Palette.pink, offset: const Offset(0, 4))],
        ),
        child: Text(text, style: const TextStyle(fontFamily: Fonts.mono, fontSize: 13.5, height: 1.4, color: Palette.card)),
      ),
    ),
  );
}

/// A sheet that rises from the bottom with a title, a body and actions on the right.
Future<T?> showPaperSheet<T>(
  BuildContext context, {
  required String title,
  required Widget Function(BuildContext context) body,
  required List<Widget> Function(BuildContext context) actions,
}) {
  return showModalBottomSheet<T>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    builder: (context) => Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(20, 12, 20, 18),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(
                width: 42,
                height: 5,
                decoration: BoxDecoration(color: Palette.line2, borderRadius: BorderRadius.circular(3)),
              ),
            ),
            const SizedBox(height: 18),
            Text(title, style: const TextStyle(fontFamily: Fonts.display, fontSize: 22, height: 1.15, color: Palette.ink)),
            const SizedBox(height: 16),
            body(context),
            const SizedBox(height: 20),
            Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                for (final (i, a) in actions(context).indexed) ...[if (i > 0) const SizedBox(width: 10), a],
              ],
            ),
          ],
        ),
      ),
    ),
  );
}

// ---------- motion ----------

/// Rises into place the first time it is shown; [index] staggers a list.
class Rise extends StatefulWidget {
  const Rise({super.key, required this.child, this.index = 0});

  final Widget child;
  final int index;

  @override
  State<Rise> createState() => _RiseState();
}

class _RiseState extends State<Rise> with SingleTickerProviderStateMixin {
  late final AnimationController _controller;
  late final Animation<double> _t;

  @override
  void initState() {
    super.initState();
    final delay = 45 * widget.index.clamp(0, 8);
    _controller = AnimationController(vsync: this, duration: Duration(milliseconds: 320 + delay))..forward();
    _t = CurvedAnimation(parent: _controller, curve: Interval(delay / (320 + delay), 1, curve: ease));
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: _t,
      child: widget.child,
      builder: (context, child) => Opacity(
        opacity: _t.value,
        child: Transform.translate(offset: Offset(0, 10 * (1 - _t.value)), child: child),
      ),
    );
  }
}

// ---------- the stamp and the hills ----------

/// A round rubber stamp with [text] around the edge and [icon] in the middle.
/// It stamps down whenever [text] changes.
class Stamp extends StatelessWidget {
  const Stamp({super.key, required this.text, required this.icon, this.size = 92});

  final String text;
  final IconData icon;
  final double size;

  @override
  Widget build(BuildContext context) {
    return TweenAnimationBuilder<double>(
      key: ValueKey(text),
      tween: Tween(begin: 0, end: 1),
      duration: const Duration(milliseconds: 900),
      curve: ease,
      builder: (context, t, child) => Opacity(
        opacity: t.clamp(0, 1),
        child: Transform.rotate(
          angle: (-70 + 62 * t) * math.pi / 180,
          child: Transform.scale(scale: .6 + .4 * t, child: child),
        ),
      ),
      child: SizedBox.square(
        dimension: size,
        child: CustomPaint(
          painter: _StampPainter(text),
          child: Center(child: Icon(icon, size: size * .26, color: Palette.ink)),
        ),
      ),
    );
  }
}

class _StampPainter extends CustomPainter {
  _StampPainter(this.text);

  final String text;

  @override
  void paint(Canvas canvas, Size size) {
    final s = size.width / 100;
    final center = size.center(Offset.zero);
    canvas.drawCircle(center, 47.5 * s, Paint()..color = Palette.card);
    final stroke = Paint()
      ..style = PaintingStyle.stroke
      ..color = Palette.ink;
    canvas.drawCircle(center, 47.5 * s, stroke..strokeWidth = 1.4 * s);
    canvas.drawCircle(center, 29 * s, stroke..strokeWidth = .8 * s);

    // Letters evenly round the circle, starting at the left and running over the top.
    final letters = text.toUpperCase().characters.toList();
    final step = 2 * math.pi / letters.length;
    final radius = 37 * s;
    for (final (i, letter) in letters.indexed) {
      final painter = TextPainter(
        text: TextSpan(text: letter, style: TextStyle(fontFamily: Fonts.mono, fontWeight: FontWeight.w700, fontSize: 8.6 * s, color: Palette.ink)),
        textDirection: TextDirection.ltr,
      )..layout();
      final angle = math.pi + (i + .5) * step;
      canvas.save();
      canvas.translate(center.dx + radius * math.cos(angle), center.dy + radius * math.sin(angle));
      canvas.rotate(angle + math.pi / 2);
      painter.paint(canvas, Offset(-painter.width / 2, -painter.computeDistanceToActualBaseline(TextBaseline.alphabetic)));
      canvas.restore();
    }
  }

  @override
  bool shouldRepaint(_StampPainter oldDelegate) => oldDelegate.text != text;
}

/// Etched hills with a pink sun. The lines draw themselves once, when first shown.
class Hills extends StatefulWidget {
  const Hills({super.key});

  @override
  State<Hills> createState() => _HillsState();
}

class _HillsState extends State<Hills> with SingleTickerProviderStateMixin {
  late final AnimationController _controller =
      AnimationController(vsync: this, duration: const Duration(milliseconds: 1600))..forward();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return RepaintBoundary(child: CustomPaint(painter: _HillsPainter(_controller), size: Size.infinite));
  }
}

class _HillsPainter extends CustomPainter {
  _HillsPainter(this.t) : super(repaint: t);

  final Animation<double> t;

  // The drawing is made on a 360 x 110 board, like the Isibo SVG.
  static final _backTop = Path()
    ..moveTo(0, 64)
    ..cubicTo(30, 48, 60, 40, 96, 46)
    ..cubicTo(132, 52, 150, 66, 182, 50)
    ..cubicTo(214, 34, 230, 12, 270, 20)
    ..cubicTo(310, 28, 330, 48, 360, 36);
  static final _frontTop = Path()
    ..moveTo(0, 88)
    ..cubicTo(40, 74, 80, 70, 120, 79)
    ..cubicTo(160, 88, 190, 96, 236, 77)
    ..cubicTo(282, 58, 310, 58, 360, 75);
  static final _backContours = Path()
    ..moveTo(120, 60)
    ..cubicTo(146, 62, 166, 52, 186, 46)
    ..moveTo(212, 36)
    ..cubicTo(232, 26, 252, 24, 276, 30)
    ..moveTo(290, 40)
    ..cubicTo(310, 46, 330, 44, 350, 40);
  static final _frontContours = Path()
    ..moveTo(18, 98)
    ..cubicTo(56, 88, 96, 87, 128, 94)
    ..moveTo(168, 102)
    ..cubicTo(198, 97, 220, 90, 248, 86)
    ..cubicTo(276, 82, 300, 78, 332, 84)
    ..moveTo(60, 107)
    ..cubicTo(118, 102, 196, 109, 262, 101);

  static Path _filled(Path top) => Path.from(top)
    ..lineTo(360, 110)
    ..lineTo(0, 110)
    ..close();

  static Path _partial(Path path, double fraction) {
    final out = Path();
    for (final metric in path.computeMetrics()) {
      out.addPath(metric.extractPath(0, metric.length * fraction), Offset.zero);
    }
    return out;
  }

  void _hatch(Canvas canvas, Path area, double gap, double degrees, double opacity) {
    canvas.save();
    canvas.clipPath(area);
    canvas.translate(180, 80);
    canvas.rotate(degrees * math.pi / 180);
    final paint = Paint()
      ..color = Palette.sage.withValues(alpha: opacity)
      ..strokeWidth = .8;
    for (var x = -300.0; x <= 300; x += gap) {
      canvas.drawLine(Offset(x, -300), Offset(x, 300), paint);
    }
    canvas.restore();
  }

  @override
  void paint(Canvas canvas, Size size) {
    final v = t.value;
    double phase(double from, double to) => ease.transform(((v - from) / (to - from)).clamp(0.0, 1.0));

    // Cover the box, anchored at the bottom middle.
    final scale = math.max(size.width / 360, size.height / 110);
    canvas.save();
    canvas.clipRect(Offset.zero & size);
    canvas.translate((size.width - 360 * scale) / 2, size.height - 110 * scale);
    canvas.scale(scale);

    final sun = phase(.15, .75);
    canvas.drawCircle(Offset(196, 30 + 26 * (1 - sun)), 14, Paint()..color = Palette.pink.withValues(alpha: sun));

    final hatch = phase(.35, 1);
    final back = _filled(_backTop);
    final front = _filled(_frontTop);
    _hatch(canvas, back, 5, -32, .5 * hatch);
    canvas.drawPath(front, Paint()..color = Palette.paper);
    _hatch(canvas, front, 3.2, -52, .55 * hatch);

    final line = Paint()
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round
      ..color = Palette.sage;
    final ridge = phase(0, .85);
    final contour = phase(.3, 1);
    canvas.drawPath(_partial(_backTop, ridge), line..strokeWidth = 1.4);
    canvas.drawPath(_partial(_frontTop, ridge), line);
    line
      ..strokeWidth = .8
      ..color = Palette.sage.withValues(alpha: .7);
    canvas.drawPath(_partial(_backContours, contour), line);
    canvas.drawPath(_partial(_frontContours, contour), line);
    canvas.restore();
  }

  @override
  bool shouldRepaint(_HillsPainter oldDelegate) => false;
}
