import { redact, terminalText } from './api.mjs';

const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const clearLine = '\r\x1b[2K';

export function createActivity(input, output, response, key) {
  let controller;
  let timer;
  let phase;
  let startTime;
  let frame = 0;
  let visible = false;
  let listening = false;
  let previousRaw;
  let pending = '';
  let written = '';
  const color = output.hasColors?.() && !Object.hasOwn(process.env, 'NO_COLOR') && process.env.TERM !== 'dumb';
  const paint = (style, value) => color ? `\x1b[${style}m${value}\x1b[0m` : value;
  const elapsed = () => {
    const seconds = Math.floor((Date.now() - startTime) / 1000);
    return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  };

  const clear = () => {
    if (visible) output.write(clearLine);
    visible = false;
  };
  const draw = () => {
    if (!phase) return;
    const footer = `${phase} · ${elapsed()} · Esc to cancel`;
    const available = Math.max(0, (output.columns ?? 80) - 5);
    output.write(clearLine + `  ${paint('91', frames[frame++ % frames.length])} ${paint('90', footer.slice(0, available))}`);
    visible = true;
  };
  const onKey = (_character, keypress) => {
    if (keypress?.name !== 'escape' && !(keypress?.ctrl && keypress.name === 'c')) return;
    controller?.abort(new Error('Turn canceled.'));
  };
  const resumeInput = () => {
    if (!controller || controller.signal.aborted || listening) return;
    previousRaw = Boolean(input.isRaw);
    input.setRawMode(true);
    input.on('keypress', onKey);
    input.resume();
    listening = true;
  };
  const pauseInput = () => {
    if (!listening) return;
    input.off('keypress', onKey);
    input.setRawMode(previousRaw);
    input.pause();
    listening = false;
  };
  const emit = (text, flush = false) => {
    let printable = redact(pending + text, key);
    pending = '';
    if (key && !flush) {
      let length = Math.min(key.length - 1, printable.length);
      while (length > 0 && !printable.endsWith(key.slice(0, length))) length--;
      if (length) {
        pending = printable.slice(-length);
        printable = printable.slice(0, -length);
      }
    }
    if (!printable) return;
    phase = null;
    clear();
    written += printable;
    response.write(terminalText(printable));
  };
  const finishText = (flush = true) => {
    if (flush) emit('', true);
    else pending = '';
    const result = written;
    if (written && !written.endsWith('\n')) response.write('\n');
    written = '';
    return result;
  };
  const stage = (label) => {
    finishText();
    phase = label;
    draw();
  };
  const stop = () => {
    finishText(false);
    clearInterval(timer);
    phase = null;
    clear();
    pauseInput();
    controller = null;
  };

  return {
    begin(label) {
      controller = new AbortController();
      startTime = Date.now();
      resumeInput();
      stage(label);
      timer = setInterval(draw, 120);
      timer.unref();
      return controller.signal;
    },
    stage,
    text: emit,
    pause() {
      finishText();
      phase = null;
      clear();
      pauseInput();
    },
    resume(label) {
      resumeInput();
      if (controller) stage(label);
    },
    finish(answer) {
      const streamed = finishText();
      stop();
      return streamed.trim() === redact(answer, key).trim();
    },
    stop,
    summary(success) {
      const label = success ? 'Done' : 'Stopped';
      output.write(`  ${paint(success ? '32' : '33', label)} ${paint('90', `· ${elapsed()}`)}\n`);
    },
  };
}
