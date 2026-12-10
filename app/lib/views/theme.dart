import 'package:flutter/material.dart';

/// Paper, ink and pink: the same palette as the Isibo app.
abstract final class Palette {
  static const paper = Color(0xFFF1EADF);
  static const card = Color(0xFFFBF7F0);
  static const card2 = Color(0xFFF5EEE3);
  static const ink = Color(0xFF1F1C1A);
  static const ink2 = Color(0xFF5D564E);
  static const ink3 = Color(0xFF8F877C);
  static const line = Color(0xFFE4DACB);
  static const line2 = Color(0xFFCDBFAA);

  static const pink = Color(0xFFE8477E);
  static const pinkInk = Color(0xFFC02A5E);
  static const pinkDeep = Color(0xFF8F1F47);
  static const pinkSoft = Color(0xFFF5D0DC);
  static const pinkWash = Color(0xFFFBE7ED);
  static const sage = Color(0xFF6E8B67);
  static const sageInk = Color(0xFF4B6845);
  static const sageSoft = Color(0xFFE2E8D7);
  static const tan = Color(0xFFDCC6A0);
  static const tanSoft = Color(0xFFEFE3CB);
  static const danger = Color(0xFFB3372B);
  static const dangerDeep = Color(0xFF7A2219);
  static const dangerSoft = Color(0xFFF7E0DA);
  static const warn = Color(0xFF93600F);
  static const warnSoft = Color(0xFFF6E8CC);
}

/// Shrikhand for the name, Archivo Black for headings, Space Mono for everything else.
abstract final class Fonts {
  static const logo = 'Shrikhand';
  static const display = 'ArchivoBlack';
  static const mono = 'SpaceMono';
  static const hand = 'Caveat';
}

const ease = Cubic(.2, .8, .2, 1);

ThemeData hamagaraTheme() {
  const scheme = ColorScheme.light(
    primary: Palette.ink,
    onPrimary: Palette.card,
    secondary: Palette.pink,
    onSecondary: Colors.white,
    surface: Palette.card,
    onSurface: Palette.ink,
    onSurfaceVariant: Palette.ink2,
    error: Palette.danger,
    outline: Palette.line2,
    outlineVariant: Palette.line,
  );
  final base = ThemeData(useMaterial3: true, colorScheme: scheme, fontFamily: Fonts.mono);
  return base.copyWith(
    scaffoldBackgroundColor: Palette.paper,
    splashFactory: NoSplash.splashFactory,
    highlightColor: Palette.pinkWash,
    textTheme: base.textTheme.apply(bodyColor: Palette.ink, displayColor: Palette.ink),
    textSelectionTheme: const TextSelectionThemeData(
      cursorColor: Palette.pinkInk,
      selectionColor: Palette.pinkSoft,
      selectionHandleColor: Palette.pink,
    ),
    progressIndicatorTheme: const ProgressIndicatorThemeData(color: Palette.pink),
    bottomSheetTheme: const BottomSheetThemeData(
      backgroundColor: Palette.card,
      modalBarrierColor: Color(0x731F1C1A),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(26))),
      showDragHandle: false,
    ),
    snackBarTheme: const SnackBarThemeData(
      behavior: SnackBarBehavior.floating,
      backgroundColor: Palette.ink,
      contentTextStyle: TextStyle(fontFamily: Fonts.mono, fontSize: 13.5, color: Palette.card),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.all(Radius.circular(16))),
      elevation: 0,
    ),
    tooltipTheme: const TooltipThemeData(
      decoration: BoxDecoration(color: Palette.ink, borderRadius: BorderRadius.all(Radius.circular(8))),
      textStyle: TextStyle(fontFamily: Fonts.mono, fontSize: 12, color: Palette.card),
    ),
  );
}
