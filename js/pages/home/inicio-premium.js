/* Entrada de marca única y decorativa. El HTML ya nace visible e interactivo. */
(function () {
  'use strict';
  if (window.TintinHomePremiumBooted) return;
  window.TintinHomePremiumBooted = true;

  function waitForArt(image) {
    return new Promise(resolve => {
      if (!image) { resolve(false); return; }
      let settled = false, attempt = 0;
      const finish = success => {
        if (settled) return;
        settled = true;
        image.removeEventListener('load', check);
        image.removeEventListener('error', failed);
        resolve(success);
      };
      async function check() {
        const currentAttempt = ++attempt;
        if (settled || !image.complete) return;
        if (!image.naturalWidth) { finish(false); return; }
        const source = image.currentSrc || image.src;
        try { if (typeof image.decode === 'function') await image.decode(); }
        catch {
          if (currentAttempt !== attempt || settled) return;
          if (source !== (image.currentSrc || image.src) || !image.complete) { check(); return; }
          finish(false);
          return;
        }
        if (currentAttempt !== attempt || settled) return;
        if (source !== (image.currentSrc || image.src) || !image.complete) { check(); return; }
        finish(image.naturalWidth > 0);
      }
      function failed() {
        if (image.complete && !image.naturalWidth) finish(false);
        else check();
      }
      image.addEventListener('load', check);
      image.addEventListener('error', failed);
      check();
    });
  }

  function boot() {
    const hero = document.querySelector('#hero[data-tt-banner="suitcase-20261104"]');
    const root = document.documentElement;
    if (!hero) { root.classList.remove('tt-home-art-pending'); return; }
    const picture = hero.querySelector('.tt-hero-suitcase');
    waitForArt(picture?.querySelector('img')).then(decoded => {
      if (!decoded) {
        picture?.setAttribute('data-tt-image-error', '');
        picture?.setAttribute('aria-hidden', 'true');
      }
      root.classList.remove('tt-home-art-pending');
    });
    const brand = hero.querySelector('.tt-hero-brand');
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    const firstPaint = performance.getEntriesByName('first-contentful-paint')[0]?.startTime;
    if (firstPaint !== undefined && performance.now() - firstPaint > 500) return;
    if (!brand?.animate || preference.matches || document.hidden || window.scrollY > 24) return;

    // Sin estado previo ni fill persistente. Una carga lenta no oculta enlaces
    // ni hace que la portada aparezca de nuevo después de haber comenzado a usarla.
    const animation = brand.animate([
      { opacity: .8, transform: 'translateY(4px)' },
      { opacity: 1, transform: 'none' }
    ], { duration: 200, easing: 'ease-out' });
    const stop = () => animation.cancel();
    const stopOnPreference = event => { if (event.matches) stop(); };
    const stopWhenHidden = () => { if (document.hidden) stop(); };
    const clear = () => {
      window.removeEventListener('pagehide', stop);
      window.removeEventListener('scroll', stop);
      preference.removeEventListener?.('change', stopOnPreference);
      document.removeEventListener('visibilitychange', stopWhenHidden);
    };
    window.addEventListener('pagehide', stop, { once: true });
    window.addEventListener('scroll', stop, { once: true, passive: true });
    preference.addEventListener?.('change', stopOnPreference);
    document.addEventListener('visibilitychange', stopWhenHidden);
    animation.finished.then(clear, clear);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
