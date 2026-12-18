import { readFileSync, readdirSync } from 'node:fs';
import postcss from 'postcss';
import valueParser from 'postcss-value-parser';
import { describe, expect, it } from 'vitest';

const stylesDir = new URL('../../styles/', import.meta.url);
const TOKENS_FILE = 'tokens.css';

const ALLOWED_KEYWORDS = new Set(['transparent', 'currentcolor', 'inherit']);
const COLOR_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'device-cmyk', 'light-dark']);
// Properties whose words are names, not colors: a font called "Tan" or a grid area called "red" is not a color.
const NAME_PROPS = /^(font|font-family|content|grid-area|grid-template-areas|animation|animation-name|transition|transition-property|will-change)$/;
const NAMED_COLORS = new Set(
  `aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse
  chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta
  darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet
  deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green
  greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral
  lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray
  lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple
  mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite
  navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink
  plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue
  slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow
  yellowgreen canvas canvastext linktext visitedtext activetext buttonface buttontext buttonborder field fieldtext highlight
  highlighttext selecteditem selecteditemtext mark marktext graytext accentcolor accentcolortext`.split(/\s+/),
);

/** Every color written as a literal in a CSS source: hex, color functions and named colors. var(--token) is not a literal. */
function colorLiterals(css: string, file: string): string[] {
  const found: string[] = [];
  postcss.parse(css, { from: file }).walkDecls((decl) => {
    const namesOnly = NAME_PROPS.test(decl.prop);
    valueParser(decl.value).walk((node) => {
      const at = `${file}:${decl.source?.start?.line} ${decl.prop}: ${decl.value}`;
      if (node.type === 'function') {
        const fn = node.value.toLowerCase();
        if (COLOR_FUNCTIONS.has(fn)) {
          found.push(`${at} -> ${fn}()`);
          return false;
        }
        if (fn === 'url') return false;
      }
      if (node.type !== 'word') return;
      const word = node.value.toLowerCase();
      if (/^#[0-9a-f]{3,8}$/.test(word)) found.push(`${at} -> ${node.value}`);
      else if (!namesOnly && NAMED_COLORS.has(word) && !ALLOWED_KEYWORDS.has(word)) found.push(`${at} -> ${node.value}`);
    });
  });
  return found;
}

describe('color tokens', () => {
  const files = readdirSync(stylesDir).filter((f) => f.endsWith('.css'));

  it('finds the shipped stylesheets', () => {
    expect(files.sort()).toEqual(['added.css', 'app.css', 'gate.css', 'tokens.css']);
  });

  it.each(files.filter((f) => f !== TOKENS_FILE))('%s takes every color from tokens.css', (file) => {
    expect(colorLiterals(readFileSync(new URL(file, stylesDir), 'utf8'), file)).toEqual([]);
  });

  it('only references tokens that tokens.css defines', () => {
    const defined = new Set<string>();
    postcss.parse(readFileSync(new URL(TOKENS_FILE, stylesDir), 'utf8')).walkDecls(/^--/, (d) => void defined.add(d.prop));
    // Set per element by the stylesheet itself, not palette tokens.
    const local = new Set(['--mode', '--m']);
    const missing: string[] = [];
    for (const file of files) {
      postcss.parse(readFileSync(new URL(file, stylesDir), 'utf8')).walkDecls((decl) => {
        for (const [, name] of decl.value.matchAll(/var\((--[\w-]+)/g)) if (!defined.has(name) && !local.has(name)) missing.push(`${file}: ${name}`);
      });
    }
    expect(missing).toEqual([]);
  });

  it('catches hex, functional and named colors, and lets tokens through', () => {
    const css = `a { color: #1a2B3c; background: rgb(0 0 0 / 50%); border: 1px solid red; outline-color: var(--accent);
      box-shadow: 0 0 0 1px color-mix(in srgb, var(--mode) 30%, transparent); fill: currentColor; font-family: Tan, serif; }`;
    expect(colorLiterals(css, 'x.css').map((l) => l.split(' -> ')[1])).toEqual(['#1a2B3c', 'rgb()', 'red']);
  });
});
