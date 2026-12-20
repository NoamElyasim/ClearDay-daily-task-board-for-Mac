// A notice pill above the toasts: a line of text and a few buttons, staying
// until it is answered. The update notice (updates.js) and the Claude Desktop
// one (desktop-note.js) each keep their own.

export function button(label, cls, onClick, tip) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = label;
  if (tip) b.title = tip;
  b.addEventListener('click', onClick);
  return b;
}

export function notePill(id) {
  let note = null;
  const show = (text, buttons = []) => {
    if (!note) {
      note = document.createElement('div');
      note.id = id;
      note.className = 'note-pill';
      note.setAttribute('role', 'status');
      document.getElementById('toasts').prepend(note);
    }
    const span = Object.assign(document.createElement('span'), { className: 'un-text', textContent: text });
    note.replaceChildren(span, ...buttons);
  };
  const hide = () => {
    if (!note) return;
    note.classList.add('closing');
    const el = note;
    note = null;
    el.addEventListener('animationend', () => el.remove(), { once: true });
    setTimeout(() => el.remove(), 250);
  };
  return { show, hide, shown: () => !!note };
}
