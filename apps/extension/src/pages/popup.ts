import { getBrowser } from '../shared/browser';
import { initPage } from './common';
import { $, icon } from './dom';

initPage();

$('#open-app').append(icon('external', 'icon icon-sm'));

async function openPage(path: string): Promise<void> {
  const b = getBrowser();
  if (b) await b.tabs.create({ url: b.runtime.getURL(path), active: true });
  window.close();
}

$('#reveal-file').addEventListener('click', () => void openPage('pages/reveal.html'));
$('#hide-file').addEventListener('click', () => void openPage('pages/hide.html'));
