import './styles.css';
import { startApp } from './app';
import { FONT_FAMILY, FONT_URL } from './model/text';

// register the bundled font for on-screen text (export uses glyph outlines from the same file)
const ff = new FontFace(FONT_FAMILY, `url(${FONT_URL})`);
ff.load().then((f) => document.fonts.add(f)).catch(() => {});

startApp(document.getElementById('app')!);
