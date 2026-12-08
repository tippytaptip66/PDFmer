import { TOOLS, getToolSvgIcon } from './tools-registry.js';

function openWorkspace(toolId = '') {
  const query = toolId ? `?tool=${encodeURIComponent(toolId)}` : '';
  const url = chrome?.runtime?.getURL
    ? chrome.runtime.getURL(`workspace.html${query}`)
    : `workspace.html${query}`;

  if (chrome?.tabs?.create) {
    chrome.tabs.create({ url });
    window.close();
  } else {
    window.open(url, '_blank');
  }
}

document.getElementById('open-studio-btn').addEventListener('click', () => openWorkspace());

const grid = document.getElementById('popup-grid');
TOOLS.forEach((tool) => {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'popup-card';
  card.innerHTML = `
    <span class="popup-icon" style="background:${tool.color}">${getToolSvgIcon(tool.icon)}</span>
    <span class="popup-title">${tool.title}</span>
  `;
  card.addEventListener('click', () => openWorkspace(tool.id));
  grid.appendChild(card);
});
