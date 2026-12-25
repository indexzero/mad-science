import { registerElements } from '/src/elements.js';

const shell = document.querySelector('#shell');
function log(instance, text, kind = 'output') {
  shell.querySelector('.empty')?.remove();
  const line = document.createElement('p');
  line.className = kind;
  const label = document.createElement('span');
  label.className = 'shell-label';
  label.textContent = instance;
  const value = document.createElement('span');
  value.textContent = text;
  line.append(label, value);
  shell.append(line);
  while (shell.children.length > 128) shell.firstElementChild.remove();
  shell.scrollTop = shell.scrollHeight;
}
document.querySelector('#clear-shell').addEventListener('click', () => shell.replaceChildren());
for (const panel of document.querySelectorAll('.instance')) {
  const element = panel.querySelector('washe-sandbox');
  const name = panel.id === 'panel-a' ? 'A' : 'B';
  const commands = panel.querySelectorAll('[data-command]');
  let busy = false;
  function refresh() {
    panel.querySelector('.state').textContent = element.state;
    panel.querySelector('.state').dataset.state = element.state;
    panel.querySelector('.state-message').textContent = element.message;
    commands.forEach((button) => { button.disabled = busy || element.state !== 'active'; });
    panel.querySelector('[data-action="toggle"]').textContent = element.isConnected ? 'Remove' : 'Reconnect';
    panel.querySelector('[data-action="restart"]').disabled = !element.isConnected || element.state === 'loading';
  }
  element.addEventListener('washe-state', refresh);
  element.addEventListener('washe-output', (event) => log(name, event.detail.text));
  async function run(verb) {
    busy = true;
    refresh();
    log(name, '> ' + verb, 'command');
    try { await element.run(verb, panel.querySelector('input').value); }
    catch (error) { log(name, error.message, 'error'); }
    finally { busy = false; refresh(); }
  }
  panel.querySelector('form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (!busy && element.state === 'active') void run('put');
  });
  panel.querySelector('[data-command="get"]').addEventListener('click', () => void run('get'));
  panel.querySelector('select').addEventListener('change', (event) =>
    element.querySelector('washe-store').setAttribute('access', event.target.value));
  panel.querySelector('[data-action="restart"]').addEventListener('click', () => {
    void element.restart().catch((error) => log(name, error.message, 'error'));
  });
  panel.querySelector('[data-action="toggle"]').addEventListener('click', () => {
    if (element.isConnected) element.remove();
    else panel.querySelector('.mount').append(element);
    refresh();
  });
}
try {
  const [catalog, config] = await Promise.all(['/catalog.json', '/host-config.json'].map(async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error('Could not load host configuration');
    return response.json();
  }));
  registerElements({ catalog, ...config });
} catch (error) {
  log('HOST', error.message, 'error');
}
