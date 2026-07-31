// IBAN / referans kodu kopyalama
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-copy]');
  if (!el) return;
  const text = el.getAttribute('data-copy');
  const done = () => {
    const old = el.getAttribute('data-label') || el.textContent;
    el.setAttribute('data-label', old);
    el.textContent = 'Kopyalandı ✓';
    setTimeout(() => { el.textContent = old; }, 1600);
  };
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(done).catch(() => {});
  } else {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (_) {}
    document.body.removeChild(ta);
  }
});

// Yatırım tutarından tahmini pay adedini anında göster
const amountInput = document.getElementById('amount');
if (amountInput) {
  const out = document.getElementById('share-preview');
  const unit = parseFloat(amountInput.dataset.unit || '1') || 1;
  const update = () => {
    const raw = amountInput.value.replace(/\./g, '').replace(',', '.');
    const v = parseFloat(raw);
    if (!isFinite(v) || v <= 0) { out.textContent = '—'; return; }
    const shares = Math.floor(v / unit);
    out.textContent = shares.toLocaleString('tr-TR') + ' pay';
  };
  amountInput.addEventListener('input', update);
  update();
}

// Silme onayı
document.addEventListener('submit', (e) => {
  const f = e.target;
  if (f.dataset.confirm && !window.confirm(f.dataset.confirm)) e.preventDefault();
});
