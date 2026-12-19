const locationField = document.getElementById('location');
const entries = document.getElementById('entries');
const message = document.getElementById('message');
const up = document.getElementById('up');
const api = window.tomixLocalPicker;
let directory = '';
let parent;
let navigation = 0;

function feedback(text, error = false) {
  message.textContent = text;
  message.classList.toggle('error', error);
}

async function browse(location) {
  const request = ++navigation;
  feedback('Loading…');
  try {
    const result = await api.browse(directory, location);
    if (request !== navigation) return;
    if (result.error) { feedback(result.error, true); return; }
    directory = result.directory;
    parent = result.parent;
    up.disabled = parent === directory;
    locationField.value = directory;
    const options = result.items.map(item => {
      const option = new Option(item.folder ? item.name + '/' : item.name, item.location);
      if (item.folder) option.dataset.folder = 'true';
      return option;
    });
    entries.replaceChildren(...options);
    entries.selectedIndex = -1;
    feedback(options.length ? '' : 'No folders or model files here.');
  } catch (error) {
    if (request === navigation) feedback(error.message, true);
  }
}

async function open() {
  if (!locationField.value) { locationField.focus(); return; }
  try {
    const result = await api.open(directory, locationField.value);
    if (result?.error) feedback(result.error, true);
  } catch (error) { feedback(error.message, true); }
}

function enterSelection() {
  const selected = entries.selectedOptions[0];
  if (selected?.dataset.folder) void browse(selected.value);
  else if (selected) void open();
}

up.onclick = () => { if (parent) void browse(parent); };
document.getElementById('go').onclick = () => browse(locationField.value);
entries.onchange = () => { locationField.value = entries.value || directory; feedback(''); };
entries.ondblclick = enterSelection;
entries.onkeydown = event => {
  if (event.key === 'Enter') { event.preventDefault(); enterSelection(); }
};
locationField.oninput = () => {
  navigation++;
  entries.selectedIndex = -1;
  feedback('');
};
document.querySelector('form').onsubmit = event => { event.preventDefault(); void open(); };
document.getElementById('cancel').onclick = () => window.close();
document.onkeydown = event => { if (event.key === 'Escape') window.close(); };
void browse('');
