import { emitKeypressEvents } from 'node:readline';

const escape = '\x1b[';
const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const wide = /[\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u;

function cells(grapheme) {
  if (/^[\p{Mark}\p{Cf}]+$/u.test(grapheme)) return 0;
  return wide.test(grapheme) || /\p{Emoji_Presentation}|\uFE0F|\u20E3/u.test(grapheme) ? 2 : 1;
}

function inline(value) {
  return String(value).replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, ' ');
}

function fit(text, width) {
  let result = '';
  let used = 0;
  for (const { segment } of segments.segment(text)) {
    const next = cells(segment);
    if (used + next > width) break;
    result += segment;
    used += next;
  }
  return { text: result, used };
}

function wrap(text, width) {
  const rows = [{ text: '', used: 0, ends: [[0, 0]] }];
  for (const { segment, index } of segments.segment(text)) {
    let row = rows.at(-1);
    const size = cells(segment);
    if (segment === '\n' || row.used + size > width) {
      row = { text: '', used: 0, ends: [[segment === '\n' ? index + 1 : index, 0]] };
      rows.push(row);
      if (segment === '\n') continue;
    }
    row.text += segment;
    row.used += size;
    row.ends.push([index + segment.length, row.used]);
  }
  if (rows.at(-1).used === width) rows.push({ text: '', used: 0, ends: [[text.length, 0]] });
  return rows;
}

function commandMatches(commands, draft) {
  if (!draft.startsWith('/') || /\s/.test(draft)) return [];
  return commands.filter(({ name }) => name.startsWith(draft));
}

export function renderComposer({ columns, rows, color }, { model, tokens, mode, commands }, { draft = '', cursor = 0, selected = -1 } = {}) {
  const width = Math.max(8, Math.min(120, (columns ?? 80) - 3));
  const indent = (columns ?? 80) > 12 ? '  ' : '';
  const contentWidth = width - 6;
  const paint = (code, text) => color ? `${escape}${code}m${text}${escape}0m` : text;
  const muted = (text) => paint('90', text);
  const accent = (text) => paint('91;1', text);
  const badge = (name, value) => `${muted(name)} ${value}`;
  const inputRows = wrap(draft, contentWidth);
  const cursorLine = inputRows.findLastIndex((line) => line.ends[0][0] <= cursor);
  const cursorCell = inputRows[cursorLine].ends.findLast(([index]) => index <= cursor)[1];
  const matches = commandMatches(commands, draft);
  const tiny = (rows ?? 24) < 13;
  const maxBody = tiny ? 2 : matches.length ? 3 : 7;
  const visibleCount = Math.min(maxBody, Math.max(tiny ? 1 : 3, inputRows.length));
  const first = Math.max(0, cursorLine - visibleCount + 1);
  const title = fit(' AskMe · Message ', width - 4);
  const lines = [indent + muted('╭─') + accent(title.text) + muted('─'.repeat(width - 3 - title.used) + '╮')];

  for (let i = 0; i < visibleCount; i++) {
    const index = first + i;
    const line = inputRows[index];
    const placeholder = !draft && index === 0 ? fit('Ask a question or describe a task…', contentWidth) : null;
    const text = placeholder ? muted(placeholder.text) : line?.text ?? '';
    const used = placeholder?.used ?? line?.used ?? 0;
    const gutter = i === 0 ? accent('›') : ' ';
    lines.push(`${indent}${muted('│')} ${gutter} ${text}${' '.repeat(contentWidth - used)} ${muted('│')}`);
  }

  lines.push(indent + muted('╰' + '─'.repeat(width - 2) + '╯'));
  const status = [
    ['MODEL', fit(inline(model), Math.max(4, Math.floor(width * 0.55))).text],
    ['TOKENS', inline(tokens)],
    ['', inline(mode)],
  ];
  let footer = '';
  let footerWidth = 0;
  const flush = () => {
    if (footer) lines.push(indent + footer);
    footer = '';
    footerWidth = 0;
  };
  for (const [label, value] of status) {
    const item = fit(label ? `${label} ${value}` : value, width);
    if (!item.used) continue;
    if (footer && footerWidth + item.used + 3 > width) flush();
    if (footer) {
      footer += muted(' · ');
      footerWidth += 3;
    }
    footer += label ? badge(label, item.text.slice(label.length + 1)) : muted(item.text);
    footerWidth += item.used;
  }
  const keys = 'Enter send   Ctrl+O newline   / commands';
  if (!matches.length && footerWidth + keys.length + 3 <= width && footer) {
    footer += ' '.repeat(width - footerWidth - keys.length) + muted(keys);
    flush();
  } else {
    flush();
    if (!matches.length && !tiny) lines.push(indent + muted(fit(keys, width).text));
  }

  if (matches.length && !tiny) {
    const start = Math.max(0, selected - 2);
    for (const [index, command] of matches.slice(start, start + 3).entries()) {
      const name = fit(command.name, Math.max(3, width - 2)).text;
      const description = fit(command.description, Math.max(0, width - name.length - 4)).text;
      const active = index + start === selected;
      lines.push(indent + (active ? accent('› ') : '  ') + (active ? accent(name) : name) +
        (description ? '  ' + muted(description) : ''));
    }
    lines.push(indent + muted(fit('↑↓ select   Tab complete   Enter run', width).text));
  }
  return {
    lines, row: cursorLine - first + 1, column: indent.length + 4 + cursorCell,
    inputRows, cursorLine, cursorCell, matches,
  };
}

export function createComposer(input, output, echo) {
  const history = [];
  emitKeypressEvents(input);

  return function compose(status) {
    return new Promise((resolve) => {
      let draft = '';
      let cursor = 0;
      let selected = -1;
      let historyIndex = history.length;
      let original = '';
      let frame;
      let pasting = false;
      let pasted = '';
      const oldRaw = input.isRaw;
      const color = output.hasColors?.() && !Object.hasOwn(process.env, 'NO_COLOR') && process.env.TERM !== 'dumb';
      const locate = (row, column) => (row > 0 ? `${escape}${row}A` : '') + `${escape}${column + 1}G`;
      const toTop = () => frame ? locate(frame.row, 0) : '\r\n';
      const draw = () => {
        const next = renderComposer({ columns: output.columns, rows: output.rows, color }, status, { draft, cursor, selected });
        output.write(`${escape}?25l${toTop()}${escape}J${next.lines.join('\r\n')}` +
          locate(next.lines.length - 1 - next.row, next.column) + `${escape}?25h`);
        frame = next;
      };
      const finish = (value) => {
        input.off('keypress', onKey);
        input.off('end', onEnd);
        output.off('resize', draw);
        input.setRawMode(Boolean(oldRaw));
        input.pause();
        output.write(`${escape}?2004l${toTop()}${escape}J`);
        if (value?.trim()) {
          if (history.at(-1) !== value) history.push(value);
          if (history.length > 100) history.shift();
          echo(value);
        }
        resolve(value);
      };
      const onEnd = () => finish(null);
      const replace = (from, to, text) => {
        draft = draft.slice(0, from) + text + draft.slice(to);
        cursor = from + text.length;
        selected = -1;
      };
      const insert = (text) => replace(cursor, cursor, text);
      const neighbor = (direction) => {
        const stops = Array.from(segments.segment(draft), ({ index }) => index).concat(draft.length);
        return direction < 0 ? stops.findLast((stop) => stop < cursor) ?? 0
          : stops.find((stop) => stop > cursor) ?? draft.length;
      };
      const vertical = (direction) => {
        const line = frame.inputRows[frame.cursorLine + direction];
        if (line) {
          cursor = line.ends.findLast(([, cell]) => cell <= frame.cursorCell)[0];
          return;
        }
        if (historyIndex === history.length) original = draft;
        historyIndex = Math.max(0, Math.min(history.length, historyIndex + direction));
        draft = history[historyIndex] ?? original;
        cursor = draft.length;
        selected = -1;
      };
      const onKey = (text, key = {}) => {
        const name = key.name;
        if (name === 'paste-start') {
          pasting = true;
          pasted = '';
          return;
        }
        if (pasting) {
          if (name === 'paste-end') {
            pasting = false;
            insert(pasted.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n').map(inline).join('\n'));
            draw();
          } else if (typeof text === 'string') {
            pasted += text;
          }
          return;
        }
        const choice = frame.matches[selected];
        if (key.ctrl && (name === 'c' || (name === 'd' && !draft))) return finish(null);
        if (name === 'enter' || (key.ctrl && ['o', 'j'].includes(name)) || (name === 'return' && (key.meta || key.shift))) {
          insert('\n');
        } else if (name === 'return') {
          if (draft.trim()) return finish(choice?.name ?? draft);
        } else if (name === 'tab') {
          const command = choice ?? frame.matches[0];
          if (command) replace(0, draft.length, command.name + (command.arguments ? ' ' : ''));
        } else if (name === 'up' || name === 'down') {
          const direction = name === 'up' ? -1 : 1;
          if (frame.matches.length) selected = Math.max(0, Math.min(frame.matches.length - 1, selected + direction));
          else vertical(direction);
        } else if (name === 'left' || name === 'right') {
          cursor = neighbor(name === 'left' ? -1 : 1);
        } else if (name === 'home' || (key.ctrl && name === 'a')) {
          cursor = draft.lastIndexOf('\n', cursor - 1) + 1;
        } else if (name === 'end' || (key.ctrl && name === 'e')) {
          const next = draft.indexOf('\n', cursor);
          cursor = next === -1 ? draft.length : next;
        } else if (name === 'backspace') {
          replace(neighbor(-1), cursor, '');
        } else if (name === 'delete' || (key.ctrl && name === 'd')) {
          replace(cursor, neighbor(1), '');
        } else if (key.ctrl && name === 'u') {
          replace(0, cursor, '');
        } else if (name === 'escape') {
          if (frame.matches.length) replace(0, draft.length, '');
        } else if (!key.ctrl && !key.meta && typeof text === 'string') {
          insert(inline(text));
        }
        draw();
      };

      input.setRawMode(true);
      input.on('keypress', onKey);
      input.once('end', onEnd);
      output.on('resize', draw);
      output.write(`${escape}?2004h`);
      draw();
      input.resume();
    });
  };
}
