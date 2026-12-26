// Save a conversation export the renderer prepared (see frontend lib/conversationExport.ts).
// Markdown is written as-is, with its images in a sibling "<name>.assets" folder;
// PDF is printed from the prepared HTML in a hidden, script-free window.
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const MAX_TEXT = 40 * 1024 * 1024;
const MAX_REPORT = 4 * 1024 * 1024;
const MAX_ASSETS = 500;
const FILE_TYPES = {
  pdf: { name: 'PDF', extensions: ['pdf'] },
  markdown: { name: 'Markdown', extensions: ['md', 'markdown'] },
  word: { name: 'Word', extensions: ['docx'] },
};
const MAX_ASSET_BYTES = 8 * 1024 * 1024;
const SAFE_ASSET = /^image-\d{1,4}\.(png|jpg|gif|webp)$/;

/** Same rules as the renderer's exportFileBase; repeated here so a bad payload cannot pick a path. */
export function safeFileBase(name) {
  // eslint-disable-next-line no-control-regex
  const base = String(name ?? '').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[.\s]+|[.\s]+$/g, '');
  if (!base || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base)) return 'Covey';
  return [...base].slice(0, 80).join('');
}

/** Validates the renderer's payload; returns a clean copy or null. */
export function validateExportPayload(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const fileBase = safeFileBase(payload.fileBase);
  if (payload.format === 'markdown') {
    if (typeof payload.markdown !== 'string' || payload.markdown.length > MAX_TEXT) return null;
    const assets = Array.isArray(payload.assets) ? payload.assets : [];
    if (assets.length > MAX_ASSETS) return null;
    const clean = [];
    for (const asset of assets) {
      const name = typeof asset?.path === 'string' ? asset.path.split('/').pop() : '';
      if (!SAFE_ASSET.test(name) || typeof asset.base64 !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(asset.base64)) return null;
      const bytes = Buffer.from(asset.base64, 'base64');
      if (bytes.length > MAX_ASSET_BYTES) return null;
      clean.push({ name, bytes, relative: asset.path });
    }
    return { format: 'markdown', fileBase, markdown: payload.markdown, assets: clean };
  }
  if (payload.format === 'pdf') {
    if (typeof payload.html !== 'string' || payload.html.length > MAX_TEXT) return null;
    return { format: 'pdf', fileBase, html: payload.html, dark: payload.dark === true };
  }
  if (payload.format === 'word') {
    if (typeof payload.markdown !== 'string' || !payload.markdown.trim() || payload.markdown.length > MAX_REPORT) return null;
    return { format: 'word', fileBase, markdown: payload.markdown };
  }
  return null;
}

/**
 * Rewrites the renderer's placeholder asset folder ("assets/") to the folder
 * actually created next to the chosen file, so links stay relative.
 */
export function relinkAssets(markdown, assets, folder) {
  let out = markdown;
  for (const asset of assets) out = out.split(`](${encodeURI(asset.relative)})`).join(`](${encodeURI(`${folder}/${asset.name}`)})`);
  return out;
}

export function createConversationExporter({ dialog, BrowserWindow, getWindow, defaultDirectory, writeWord }) {
  async function choosePath(format, fileBase) {
    const ext = FILE_TYPES[format].extensions[0];
    const parent = getWindow();
    const options = {
      defaultPath: join(defaultDirectory(), `${fileBase}.${ext}`),
      filters: [FILE_TYPES[format]],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    };
    const result = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return null;
    return extname(result.filePath) ? result.filePath : `${result.filePath}.${ext}`;
  }

  async function printPdf(html, dark) {
    const folder = mkdtempSync(join(tmpdir(), 'covey-export-'));
    const page = join(folder, 'conversation.html');
    writeFileSync(page, html, 'utf8');
    const printer = new BrowserWindow({
      show: false,
      width: 900,
      height: 1200,
      backgroundColor: dark ? '#17181a' : '#ffffff',
      webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, images: true, webSecurity: true, spellcheck: false, partition: 'covey-export' },
    });
    try {
      // Nothing in the page may reach the network or open anything. The window
      // has its own in-memory session, so this filter touches no other window.
      printer.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_details, callback) => callback({ cancel: true }));
      printer.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      printer.webContents.on('will-navigate', event => event.preventDefault());
      await printer.loadURL(pathToFileURL(page).href);
      return await printer.webContents.printToPDF({ printBackground: true, pageSize: 'A4', preferCSSPageSize: true });
    } finally {
      printer.destroy();
      rmSync(folder, { recursive: true, force: true });
    }
  }

  return async function exportConversation(payload) {
    const clean = validateExportPayload(payload);
    if (!clean) return { status: 'invalid' };
    const target = await choosePath(clean.format, clean.fileBase);
    if (!target) return { status: 'canceled' };
    try {
      if (clean.format === 'pdf') {
        writeFileSync(target, await printPdf(clean.html, clean.dark));
      } else if (clean.format === 'word') {
        writeFileSync(target, await writeWord(clean.markdown));
      } else {
        let markdown = clean.markdown;
        if (clean.assets.length) {
          const folder = `${basename(target, extname(target))}.assets`;
          const directory = join(dirname(target), folder);
          mkdirSync(directory, { recursive: true });
          for (const asset of clean.assets) writeFileSync(join(directory, asset.name), asset.bytes);
          markdown = relinkAssets(markdown, clean.assets, folder);
        }
        writeFileSync(target, markdown, 'utf8');
      }
      return { status: 'saved', name: basename(target) };
    } catch (error) {
      console.warn('[export] Could not save the conversation:', error?.code || error?.message);
      return { status: 'failed' };
    }
  };
}
