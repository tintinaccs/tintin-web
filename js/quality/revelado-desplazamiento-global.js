/* Las páginas públicas no modifican contenido al desplazar. El único reveal
   de entrada pertenece a la marca de la portada (inicio-premium.js). */
(function () {
  'use strict';
  if (window.TintinGlobalScrollRevealBooted) return;
  window.TintinGlobalScrollRevealBooted = true;

  const preference = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const path = window.location.pathname.toLowerCase().replace(/\/+$/, '');
  if (/\/(?:admin|admin-images|checkout|login|perfil)(?:\.html)?$/.test(path)) return;

  const excluded = '#tt-loader,#tt-intro,#tt-privacy-consent,.tt-header,.tt-tabbar,.tt-mobile-tabs,.tt-mobile-menu,.tt-cart-drawer,.tt-search-panel,.tt-collections-sheet,.tt-account-panel,.modal';
  const control = 'button,.tt-btn';
  let pressed = null;

  function clear() {
    pressed?.classList.remove('tt-premium-pressed');
    pressed = null;
  }

  function updatePreference() {
    document.documentElement.classList.toggle('tt-reveal-reduced-motion', preference?.matches === true);
    if (preference?.matches) clear();
  }

  const style = document.createElement('style');
  style.textContent = '.tt-premium-pressed{transform:scale(.988)!important}';
  document.head.appendChild(style);

  document.addEventListener('pointerdown', event => {
    if (!event.isPrimary || preference?.matches) return;
    const target = event.target.closest?.(control);
    if (!target || target.matches(':disabled,[aria-disabled="true"]') || target.closest(excluded)) return;
    clear();
    pressed = target;
    pressed.classList.add('tt-premium-pressed');
  }, { passive: true });
  document.addEventListener('pointerup', clear, { passive: true });
  document.addEventListener('pointercancel', clear, { passive: true });
  window.addEventListener('blur', clear);
  document.addEventListener('visibilitychange', () => { if (document.hidden) clear(); });
  preference?.addEventListener?.('change', updatePreference);
  updatePreference();
})();
