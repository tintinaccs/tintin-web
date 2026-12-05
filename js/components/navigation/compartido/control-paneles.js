/* Tintin shared navigation state machine. One modal, backdrop and scroll lock. */
(() => {
  'use strict';

  if (window.TintinSurfaceController) return;

  const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  const INSTANT_MENUS = new Set(['desktop-shop', 'tablet-menu', 'mobile-shop']);
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

  class SurfaceController {
    constructor() {
      this.state = 'idle';
      this.surface = 'none';
      this.registry = new Map();
      this.trigger = null;
      this.operation = 0;
      this.animations = new Set();
      this.lockedScrollY = 0;
      this.savedBodyStyles = null;
      this.savedHtmlStyles = null;
      this.inertState = new Map();
      this.breakpoint = this.getBreakpoint();
      this.backdrop = null;
      this.morphLayer = null;
      this.resizeFrame = 0;
      this.viewportScrollFrame = 0;
      this.viewportSignature = '';
      this.onKeyDown = this.onKeyDown.bind(this);
      this.onClick = this.onClick.bind(this);
      this.onResize = this.onResize.bind(this);
      this.onViewportScroll = this.onViewportScroll.bind(this);
      document.addEventListener('keydown', this.onKeyDown);
      document.addEventListener('click', this.onClick, true);
      addEventListener('resize', this.onResize, { passive: true });
      addEventListener('orientationchange', this.onResize, { passive: true });
      window.visualViewport?.addEventListener('resize', this.onResize, { passive: true });
      window.visualViewport?.addEventListener('scroll', this.onViewportScroll, { passive: true });
      this.syncViewport();
      // Privacidad es una superficie propia, por encima del panel, incluso si llega tarde.
      if (document.body) new MutationObserver(records => {
        if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(node => node.id === 'tt-privacy-consent'))) this.syncModalAccessibility();
      }).observe(document.body, { childList: true });
    }

    connect({ backdrop, morphLayer }) {
      this.backdrop = backdrop || null;
      this.morphLayer = morphLayer || null;
      if (this.backdrop && this.backdrop.dataset.ttControllerReady !== '1') {
        this.backdrop.dataset.ttControllerReady = '1';
        this.backdrop.addEventListener('click', () => this.close('backdrop'));
      }
      return this;
    }

    register(name, config) {
      if (!name || !config?.element) return this;
      this.registry.set(name, {
        modal: config.modal !== false,
        triggerSelector: config.triggerSelector || '',
        initialFocus: config.initialFocus || FOCUSABLE,
        ...config,
      });
      config.element.dataset.ttSurface = name;
      return this;
    }

    getBreakpoint() {
      if (innerWidth < 768) return 'mobile';
      if (innerWidth <= 1024) return 'tablet';
      return 'desktop';
    }

    syncViewport() {
      const viewport = window.visualViewport;
      const html = document.documentElement;
      const style = html.style;
      const height = viewport?.height || innerHeight;
      const top = viewport?.offsetTop || 0;
      const shortSearch = this.surface === 'search' && this.getBreakpoint() === 'mobile' && height < 320;
      const inset = !viewport || (viewport.scale || 1) !== 1 ? 0
        : Math.max(0, innerHeight - height - top);
      const signature = `${height}/${top}/${inset}/${shortSearch}`;
      if (signature === this.viewportSignature) return;
      this.viewportSignature = signature;
      html.toggleAttribute('data-tt-panel-short', shortSearch);
      style.setProperty('--tt-panel-viewport-height', `${height}px`);
      style.setProperty('--tt-panel-viewport-top', `${top}px`);
      // Mantener espacio para el teclado sin recalcular todo el documento
      // cuando un desplazamiento no cambia la geometría de la superficie.
      style.setProperty('--tt-panel-keyboard-inset', `${inset}px`);
      style.setProperty('--tt-panel-nav-space', `calc(${shortSearch ? 72 : 108}px + env(safe-area-inset-bottom))`);
    }

    onViewportScroll() {
      if (this.surface === 'none' || this.viewportScrollFrame) return;
      this.viewportScrollFrame = requestAnimationFrame(() => {
        this.viewportScrollFrame = 0;
        if (this.surface !== 'none') this.syncViewport();
      });
    }

    onResize() {
      cancelAnimationFrame(this.resizeFrame);
      this.resizeFrame = requestAnimationFrame(() => {
        this.syncViewport();
        const next = this.getBreakpoint();
        const changed = next !== this.breakpoint;
        this.breakpoint = next;
        if (this.surface === 'none') return;
        if (changed || this.surface === 'desktop-shop') {
          this.close('viewport', { restoreFocus: false });
        }
      });
    }

    cancelAnimations() {
      this.animations.forEach(animation => animation.cancel());
      this.animations.clear();
      this.morphLayer?.classList.remove('is-active');
    }

    async animateSurface(element, opening) {
      if (reduceMotion.matches || (this.breakpoint === 'desktop' && element.id !== 'cart-drawer')) return;
      // Independent translate composes with the canonical CSS transform, even
      // where legacy styles use !important. Keep display until exit finishes.
      const mobile = this.breakpoint === 'mobile';
      const start = element.id === 'cart-drawer' ? '-105% 0' : mobile ? '0 100%' : '32px 0';
      const animation = element.animate(
        opening ? [{ translate: start }, { translate: '0 0' }]
          : [{ translate: '0 0' }, { translate: start }],
        { duration: opening ? (this.surface === 'cart' ? 180 : 300) : 200, easing: 'cubic-bezier(.2,.82,.2,1)', fill: 'both' }
      );
      this.animations.add(animation);
      try { await animation.finished; } catch {}
      this.animations.delete(animation);
      animation.cancel();
    }

    async animateMorph(trigger, target, opening, token) {
      if (target?.id === 'cart-drawer') return;
      if (this.breakpoint !== 'desktop' || reduceMotion.matches || !trigger?.isConnected || !target?.isConnected || !this.morphLayer) return;
      const from = trigger.getBoundingClientRect();
      const to = target.getBoundingClientRect();
      if (!from.width || !from.height || !to.width || !to.height) return;

      const layer = this.morphLayer;
      layer.classList.add('is-active');
      layer.style.width = `${to.width}px`;
      layer.style.height = `${to.height}px`;
      const start = `translate3d(${from.left}px,${from.top}px,0) scale(${Math.max(.02, from.width / to.width)},${Math.max(.02, from.height / to.height)})`;
      const end = `translate3d(${to.left}px,${to.top}px,0) scale(1,1)`;
      const animation = layer.animate(
        opening
          ? [{ transform: start, borderRadius: '999px', opacity: .72 }, { transform: end, borderRadius: '24px', opacity: .18 }]
          : [{ transform: end, borderRadius: '24px', opacity: .18 }, { transform: start, borderRadius: '999px', opacity: .72 }],
        {
          duration: opening ? (this.surface === 'cart' ? 180 : 300) : 220,
          easing: opening ? 'cubic-bezier(.2,.82,.2,1)' : 'cubic-bezier(.4,0,.6,1)',
          fill: 'both',
        }
      );
      this.animations.add(animation);
      try {
        await animation.finished;
      } catch {}
      this.animations.delete(animation);
      if (token === this.operation) layer.classList.remove('is-active');
    }

    setExpanded(config, expanded) {
      if (!config?.triggerSelector) return;
      document.querySelectorAll(config.triggerSelector).forEach(control => {
        control.setAttribute('aria-expanded', String(expanded));
      });
    }

    setBackdrop(open, surface) {
      if (!this.backdrop) return;
      this.backdrop.classList.toggle('open', open);
      this.backdrop.hidden = !open;
      this.backdrop.dataset.surface = open ? surface : 'none';
    }

    lockScroll() {
      const html = document.documentElement;
      const body = document.body;
      if (!body || html.classList.contains('tt-surface-locked')) return;

      this.lockedScrollY = scrollY || html.scrollTop || 0;
      const bodyProperties = ['position', 'top', 'left', 'right', 'width', 'overflow', 'touchAction', 'paddingRight'];
      const htmlProperties = ['overflow', 'paddingRight'];
      this.savedBodyStyles = Object.fromEntries(bodyProperties.map(property => [property, body.style[property]]));
      this.savedHtmlStyles = Object.fromEntries(htmlProperties.map(property => [property, html.style[property]]));

      const scrollbarWidth = Math.max(0, innerWidth - html.clientWidth);
      html.classList.add('tt-surface-locked');
      html.style.overflow = 'hidden';
      if (scrollbarWidth) html.style.paddingRight = `${scrollbarWidth}px`;
      Object.assign(body.style, {
        position: 'fixed',
        top: `-${this.lockedScrollY}px`,
        left: '0',
        right: '0',
        width: '100%',
        overflow: 'hidden',
        // El body fijo bloquea el fondo; touch-action:none también bloqueaba
        // el desplazamiento táctil de los resultados y demás paneles.
        touchAction: 'auto',
      });
    }

    unlockScroll() {
      const html = document.documentElement;
      const body = document.body;
      if (!body || !html.classList.contains('tt-surface-locked')) return;

      html.classList.remove('tt-surface-locked');
      Object.entries(this.savedHtmlStyles || {}).forEach(([property, value]) => {
        html.style[property] = value;
      });
      Object.entries(this.savedBodyStyles || {}).forEach(([property, value]) => {
        body.style[property] = value;
      });

      const returnY = this.lockedScrollY;
      this.savedBodyStyles = null;
      this.savedHtmlStyles = null;
      requestAnimationFrame(() => {
        // La restauración no es una navegación animada. No heredar smooth
        // scroll ni desplazar el documento si ya se abrió otro panel.
        if (!html.classList.contains('tt-surface-locked')) {
          window.scrollTo({ left: 0, top: returnY, behavior: 'instant' });
        }
      });
    }

    getMobileNavigation() {
      return this.getBreakpoint() === 'mobile' ? document.getElementById('tt-tabbar') : null;
    }

    getPrivacySurface() {
      const banner = document.getElementById('tt-privacy-consent');
      return banner && !banner.hidden && banner.getClientRects().length ? banner : null;
    }

    syncModalAccessibility() {
      const config = this.registry.get(this.surface);
      if (!config?.modal) return;
      const privacy = this.getPrivacySurface();
      if (config.element.hasAttribute('aria-modal')) config.element.setAttribute('aria-modal', String(!this.getMobileNavigation() && !privacy));
      if (!privacy && document.activeElement === document.body) this.focusFirst(config);
    }

    setBackgroundInert(activeElement, inert) {
      if (inert) {
        const navigation = this.getMobileNavigation();
        [...document.body.children].forEach(node => {
          if (!(node instanceof HTMLElement) || node === activeElement || node.contains(activeElement) || (navigation && node.contains(navigation)) || node === this.backdrop || node === this.morphLayer || node.id === 'tt-cart-feedback' || node.id === 'tt-privacy-consent' || node.tagName === 'SCRIPT') return;
          if (!this.inertState.has(node)) this.inertState.set(node, node.inert);
          node.inert = true;
        });
        return;
      }

      this.inertState.forEach((value, node) => {
        if (node.isConnected) node.inert = value;
      });
      this.inertState.clear();
    }

    focusFirst(config) {
      const target = config.element.querySelector(config.initialFocus) || config.element;
      if (!target.hasAttribute('tabindex') && target === config.element) target.tabIndex = -1;
      target.focus({ preventScroll: true });
    }

    emit() {
      document.documentElement.toggleAttribute('data-tt-search-active', this.surface === 'search');
      this.syncViewport();
      dispatchEvent(new CustomEvent('tintin:surface-change', {
        detail: { state: this.state, surface: this.surface },
      }));
    }

    async open(name, trigger = document.activeElement) {
      const config = this.registry.get(name);
      if (!config) return false;
      if (this.surface === name && (this.state === 'open' || this.state === 'opening')) return true;

      const token = ++this.operation;
      this.cancelAnimations();

      if (this.surface !== 'none') {
        const previousConfig = this.registry.get(this.surface);
        const preserveEnvironment = Boolean(previousConfig?.modal && config.modal);
        await this.close('switch', {
          restoreFocus: false,
          preserveOperation: true,
          preserveEnvironment,
        });
      }
      if (token !== this.operation) return false;

      this.state = 'opening';
      this.surface = name;
      this.trigger = trigger instanceof HTMLElement ? trigger : null;
      this.emit();
      if (config.beforeOpen) await config.beforeOpen({ trigger: this.trigger, controller: this });
      if (token !== this.operation) return false;

      const instantMenu = INSTANT_MENUS.has(name);
      config.element.classList.add('open');
      if (!instantMenu) config.element.classList.add('tt-surface-preparing');
      config.element.closest('.tt-nav-dropdown')?.classList.add('open');
      config.element.setAttribute('aria-hidden', 'false');
      this.setExpanded(config, true);

      if (config.modal) {
        this.setBackdrop(true, name);
        this.lockScroll();
        this.setBackgroundInert(config.element, true);
        this.syncModalAccessibility();
      }

      // Safari requiere enfocar durante el gesto que abrió la búsqueda.
      // No esperar la animación ni volver a mover el cursor al terminarla.
      if (name === 'search') this.focusFirst(config);
      if (!instantMenu) {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await this.animateMorph(this.trigger, config.element, true, token);
        if (token !== this.operation) return false;

        config.element.classList.remove('tt-surface-preparing');
        await this.animateSurface(config.element, true);
        if (token !== this.operation) return false;
      }
      this.state = 'open';
      if (!config.element.contains(document.activeElement) && (config.modal || this.trigger?.matches?.(':focus-visible'))) this.focusFirst(config);
      config.afterOpen?.({ trigger: this.trigger, controller: this });
      this.emit();
      return true;
    }

    async close(reason = 'api', {
      restoreFocus = true,
      preserveOperation = false,
      preserveEnvironment = false,
    } = {}) {
      if (this.surface === 'none') return false;

      const token = preserveOperation ? this.operation : ++this.operation;
      this.cancelAnimations();
      const name = this.surface;
      const config = this.registry.get(name);
      const returnTarget = this.trigger;
      this.state = 'closing';
      this.emit();

      await config?.beforeClose?.({ reason, controller: this });
      if (!preserveOperation && token !== this.operation) return false;
      if (config && !INSTANT_MENUS.has(name)) {
        await this.animateMorph(returnTarget, config.element, false, token);
        if (token !== this.operation) return false;
        await this.animateSurface(config.element, false);
        if (token !== this.operation) return false;
      }

      // Release the opener before returning focus, and evacuate any remaining
      // focus before hiding the dialog from assistive technology. Switches do
      // not restore the opener; the next surface will establish its own focus.
      if (config) this.setBackgroundInert(config.element, false);
      document.documentElement.removeAttribute('data-tt-search-active');
      if (restoreFocus) {
        const usable = target => target instanceof HTMLElement && target.isConnected
          && target.matches(FOCUSABLE) && target.getClientRects().length
          && !target.closest('[inert],[hidden]') && !config?.element.contains(target);
        const target = usable(returnTarget) ? returnTarget
          : [...document.querySelectorAll(config?.triggerSelector || '[data-nav-action="cart"]')].find(usable);
        target?.focus({ preventScroll: true });
      }
      if (config?.element.contains(document.activeElement)) document.activeElement.blur();

      if (config) {
        config.element.classList.remove('open', 'tt-surface-preparing');
        config.element.closest('.tt-nav-dropdown')?.classList.remove('open');
        config.element.setAttribute('aria-hidden', 'true');
        this.setExpanded(config, false);
      }

      if (!preserveEnvironment) {
        this.setBackdrop(false, 'none');
        this.unlockScroll();
      }

      this.surface = 'none';
      this.state = 'idle';
      this.trigger = null;
      config?.afterClose?.({ reason, controller: this });
      this.emit();
      return true;
    }

    toggle(name, trigger) {
      return this.surface === name && this.state !== 'closing'
        ? this.close('toggle') : this.open(name, trigger);
    }

    onClick(event) {
      const target = event.target instanceof Element ? event.target : null;
      const closeButton = target?.closest('#btn-search-close,#btn-cart-close,#btn-account-close,#btn-close-sheet,#btn-tablet-close,#btn-notifications-close');
      if (closeButton) {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.close('close-button');
        return;
      }

      if (target?.closest('[data-tt-surface] a[href]')) {
        this.close('navigate', { restoreFocus: false });
        return;
      }

      if (target?.closest('#tt-privacy-consent')) return;

      const trigger = target?.closest('#btn-tienda,#btn-menu-tablet,#tabbar-tienda,[data-nav-action="search"],#tabbar-search,[data-nav-action="cart"],#tabbar-cart,[data-nav-action="account"],[data-nav-action="notifications"],#tabbar-notifications');
      if (!trigger && this.surface !== 'none') {
        const openConfig = this.registry.get(this.surface);
        if (openConfig && !openConfig.modal && target && !openConfig.element.contains(target)) {
          // El primer clic fuera de una superficie no modal (ej. el mega menú
          // de escritorio) solo debe cerrarla, sin además activar lo que
          // hubiera debajo (un enlace, un botón): si no se bloquea el click
          // original, un elemento oculto tras el dropdown se activa al mismo
          // tiempo que este se cierra.
          event.preventDefault();
          event.stopImmediatePropagation();
          this.close('outside', { restoreFocus: false });
        }
        return;
      }
      if (!trigger) return;

      const surface = trigger.id === 'btn-tienda' ? 'desktop-shop'
        : trigger.id === 'btn-menu-tablet' ? 'tablet-menu'
          : trigger.id === 'tabbar-tienda' ? 'mobile-shop'
            : trigger.matches('[data-nav-action="search"],#tabbar-search') ? 'search'
              : trigger.matches('[data-nav-action="cart"],#tabbar-cart') ? 'cart'
                : trigger.matches('[data-nav-action="notifications"],#tabbar-notifications') ? 'notifications'
                  : 'account';
      if (!this.registry.has(surface)) return;

      event.preventDefault();
      event.stopImmediatePropagation();
      this.toggle(surface, trigger);
    }

    onKeyDown(event) {
      if (this.surface === 'none') return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.close('escape');
        return;
      }
      if (event.key !== 'Tab') return;

      const config = this.registry.get(this.surface);
      if (!config?.modal) return;
      const roots = [config.element];
      const navigation = this.getMobileNavigation();
      if (navigation) roots.push(navigation);
      const privacy = this.getPrivacySurface();
      if (privacy) roots.push(privacy);
      const nodes = roots.flatMap(root => [...root.querySelectorAll(FOCUSABLE)]).filter(node => node.tabIndex >= 0 && node.getClientRects().length && !node.closest('[inert],[hidden]') && getComputedStyle(node).visibility !== 'hidden');
      if (!nodes.length) {
        event.preventDefault();
        config.element.focus();
        return;
      }

      // Los paneles y la barra móvil son raíces separadas. WebKit puede saltar
      // enlaces al tabular; no delegar el siguiente foco al fondo o al navegador.
      const current = nodes.indexOf(document.activeElement);
      const next = event.shiftKey
        ? (current <= 0 ? nodes.length - 1 : current - 1)
        : (current < 0 || current === nodes.length - 1 ? 0 : current + 1);
      event.preventDefault();
      nodes[next].focus({ preventScroll: true });
    }
  }

  window.TintinSurfaceController = new SurfaceController();
  document.documentElement.dataset.ttSurfaceController = 'ready';
  dispatchEvent(new CustomEvent('tintin:surface-controller-ready'));
})();
