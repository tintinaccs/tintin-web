// La vista existente sigue siendo dueña de activar el panel y cambiar la URL.
const profileTablist = document.querySelector('.tt-profile-tabs');
if (profileTablist) {
  const tabs = [...profileTablist.querySelectorAll('[role="tab"][data-profile-tab]')];
  const setTabStop = selected => {
    if (!selected) return;
    for (const tab of tabs) tab.tabIndex = tab === selected ? 0 : -1;
  };
  const restoreSelectedTab = () => setTabStop(tabs.find(tab => tab.getAttribute('aria-selected') === 'true'));
  restoreSelectedTab();

  // Escuchar sólo la selección semántica, tanto si viene del botón como del hash.
  const selection = new MutationObserver(restoreSelectedTab);
  selection.observe(profileTablist, { attributes: true, subtree: true, attributeFilter: ['aria-selected'] });

  profileTablist.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const position = tabs.indexOf(event.target.closest?.('[data-profile-tab]'));
    if (position === -1) return;
    const last = tabs.length - 1;
    let target;
    switch (event.key) {
      case 'ArrowLeft': target = position === 0 ? last : position - 1; break;
      case 'ArrowRight': target = position === last ? 0 : position + 1; break;
      case 'Home': target = 0; break;
      case 'End': target = last; break;
      default: return; // Enter y Espacio conservan el clic nativo y su indicador de pedidos.
    }
    event.preventDefault();
    setTabStop(tabs[target]);
    tabs[target].focus();
  });

  profileTablist.addEventListener('focusout', event => {
    if (!profileTablist.contains(event.relatedTarget)) restoreSelectedTab();
  });
}
