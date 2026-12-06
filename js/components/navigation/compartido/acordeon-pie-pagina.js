const enhancedTitles = new WeakSet();

export function enhanceMobileFooter(root = document) {
  const mobile = window.matchMedia('(max-width: 480px)');

  root.querySelectorAll('.tt-footer-col').forEach((column, index) => {
    const title = column.querySelector('.tt-footer-col-title');
    const list = column.querySelector(':scope > ul');
    if (!title || !list || enhancedTitles.has(title)) return;
    enhancedTitles.add(title);

    const panelId = list.id || `tt-footer-panel-${index + 1}`;
    list.id = panelId;
    const label = title.textContent.trim();

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'tt-footer-accordion-toggle';
    // Conserva el foco hasta el cambio de nodo, aunque ya se haya aplicado
    // el display:contents de escritorio antes del evento de matchMedia.
    toggle.style.display = 'flex';
    toggle.setAttribute('aria-controls', panelId);
    const labelEl = document.createElement('span');
    labelEl.textContent = label;
    const iconEl = document.createElement('span');
    iconEl.className = 'tt-footer-accordion-icon';
    iconEl.setAttribute('aria-hidden', 'true');
    iconEl.textContent = '+';
    toggle.append(labelEl, iconEl);

    let expanded = false;
    const sync = () => {
      const focused = document.activeElement;
      if (!mobile.matches) {
        list.hidden = false;
        title.textContent = label;
        if (focused === toggle) list.querySelector('a[href]')?.focus();
        return;
      }
      if (!title.contains(toggle)) title.replaceChildren(toggle);
      toggle.setAttribute('aria-expanded', String(expanded));
      list.hidden = !expanded;
      if (!expanded && list.contains(focused)) toggle.focus();
    };

    toggle.addEventListener('click', () => {
      expanded = !expanded;
      sync();
    });
    mobile.addEventListener?.('change', sync);
    sync();
  });
}
