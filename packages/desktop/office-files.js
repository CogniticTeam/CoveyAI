// Opens, shows and copies the Word, Excel and PowerPoint files Covey made (see core/src/office). The renderer names a
// path; only an existing, ordinary Office file is ever handed to the system, never a program or a document with macros.
import { constants } from 'node:fs';
import { copyFile, lstat } from 'node:fs/promises';
import { basename, extname, isAbsolute, join } from 'node:path';

const NAMES = { '.docx': 'Word', '.xlsx': 'Excel', '.pptx': 'PowerPoint' };

export function createOfficeFiles({ shell, dialog, getWindow, defaultDirectory }) {
  return async function officeFile(action, path) {
    if (typeof path !== 'string' || !isAbsolute(path) || path.startsWith('\\\\') || !NAMES[extname(path).toLowerCase()]) return { status: 'denied' };
    try { if (!(await lstat(path)).isFile()) return { status: 'denied' }; } catch { return { status: 'missing' }; }
    if (action === 'open') return { status: (await shell.openPath(path)) ? 'failed' : 'ok' };
    if (action === 'reveal') { shell.showItemInFolder(path); return { status: 'ok' }; }
    if (action !== 'save-as') return { status: 'denied' };
    const extension = extname(path).toLowerCase();
    const options = { defaultPath: join(defaultDirectory(), basename(path)), filters: [{ name: NAMES[extension], extensions: [extension.slice(1)] }], properties: ['createDirectory', 'showOverwriteConfirmation'] };
    const parent = getWindow();
    const { canceled, filePath } = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
    if (canceled || !filePath) return { status: 'canceled' };
    const target = extname(filePath).toLowerCase() === extension ? filePath : `${filePath}${extension}`;
    try {
      // The dialog asked about the name the person saw; a name completed here must not replace another file.
      if (target !== path) await copyFile(path, target, target === filePath ? 0 : constants.COPYFILE_EXCL);
      return { status: 'ok', name: basename(target) };
    } catch (error) {
      console.warn('[office] Could not save the copy:', error?.code);
      return { status: 'failed' };
    }
  };
}
