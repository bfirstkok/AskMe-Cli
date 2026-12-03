// Terminal rendering of the company wordmark from https://www.askme.co.th/.
// The first column group uses the terminal foreground for contrast on both themes.
const wordmark = [
  '       333',
  '      34444                          66            66',
  '     344  443              88       2888          888',
  '    341    443    68888    88   668  88886      68288  688888886',
  '   444333334444   8666666  8868822   88 288    882 88  866666688',
  '  44111111111144   2222228 888866    88   886688   88  822222222',
  ' 44           144 88888888 88  2288  88    2882    88  28866',
];
const glyphs = { 1: '▀', 2: '▀', 3: '▄', 4: '█', 6: '▄', 8: '█' };
const company = 'AskMe Solutions & Consultants Co., Ltd.';

export function startupBanner(output) {
  const colorEnabled = !Object.hasOwn(process.env, 'NO_COLOR') && process.env.TERM !== 'dumb';
  const red = colorEnabled && output.hasColors?.(2 ** 24) ? '\x1b[38;2;235;42;46m'
    : colorEnabled && output.hasColors?.() ? '\x1b[91m' : '';
  const reset = red ? '\x1b[39m' : '';
  if (!output.isTTY || (output.columns ?? 0) < 64) return `${red}AskMe${reset} CLI\n`;
  const lines = wordmark.map((row) => row.replace(/[268]+|[134]+/g, (run) => {
    const pixels = [...run].map((pixel) => glyphs[pixel]).join('');
    return /[268]/.test(run[0]) ? red + pixels + reset : pixels;
  }));
  return `${lines.join('\n')}\n${company}\n\n`;
}
