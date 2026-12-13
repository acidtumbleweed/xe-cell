// The desktop from JavaScript: window.phpxe is there in phpxe-desktop's windows (and not in a browser).
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-do]');
  if (!b || !window.phpxe) return;
  const out = document.getElementById('out');
  const show = (v) => { if (out) out.textContent = typeof v === 'string' ? v : JSON.stringify(v, null, 2); };
  try {
    switch (b.dataset.do) {
      case 'notify': await phpxe.notify("xe-cell", 'From a phpxe app.'); show('Sent.'); break;
      case 'window': show('Opened ' + await phpxe.window.open('/about', { width: 520, height: 360 })); break;
      case 'copy': await phpxe.clipboard.write(document.querySelector('textarea').value); show('Copied.'); break;
      case 'pick': show(await phpxe.dialog.open({ multiple: true })); break;
      case 'close': await phpxe.window.close(); break;
    }
  } catch (err) {
    show('It failed: ' + err.message);
  }
});
