// Pictures placed in Word and PowerPoint files, read from the workspace.
import { readFileSync, statSync } from 'node:fs';

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

function sizeOf(data) {
  if (data.length > 24 && data.readUInt32BE(0) === 0x89504e47) return { type: 'png', width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  if (data.toString('latin1', 0, 3) === 'GIF') return { type: 'gif', width: data.readUInt16LE(6), height: data.readUInt16LE(8) };
  if (data[0] === 0xff && data[1] === 0xd8) {
    let turned = false;
    for (let at = 2; at + 9 < data.length;) {
      if (data[at] !== 0xff) { at++; continue; }
      const marker = data[at + 1];
      if (marker === 0xff) { at++; continue; }
      const length = data.readUInt16BE(at + 2);
      if (marker === 0xe1 && data.toString('latin1', at + 4, at + 8) === 'Exif') turned = exifTurned(data.subarray(at + 10, at + 2 + length));
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { type: 'jpeg', width: data.readUInt16BE(at + 7), height: data.readUInt16BE(at + 5), turned };
      at += 2 + length;
    }
  }
  return null;
}
function exifTurned(tiff) {
  try {
    const little = tiff.toString('latin1', 0, 2) === 'II';
    const u16 = at => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
    const u32 = at => (little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
    const start = u32(4);
    for (let i = 0; i < u16(start); i++) if (u16(start + 2 + i * 12) === 0x0112) return u16(start + 2 + i * 12 + 8) >= 5;
  } catch { /* no usable orientation */ }
  return false;
}

/** resolve(path) → absolute path inside the allowed folders, or throws. */
export function loadImage(path, resolve) {
  if (/^(?:https?|data):/i.test(path)) throw new Error(`图片“${path.slice(0, 80)}”是网络地址。请先把图片保存到工作目录，再用本地路径插入`);
  const file = resolve(path);
  let stat;
  try { stat = statSync(file); } catch { throw new Error(`找不到图片：${path}`); }
  if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) throw new Error(`图片“${path}”无法使用，单张不能超过 20 MB`);
  const data = readFileSync(file);
  const size = sizeOf(data);
  if (!size || !size.width || !size.height) throw new Error(`图片“${path}”不是 PNG、JPG 或 GIF`);
  // Office does not turn a photo by its EXIF orientation, so a sideways one is reported instead of placed wrongly.
  return { data, ...size, extension: size.type === 'jpeg' ? 'jpg' : size.type };
}
export function addImagePart(pkg, folder, image) {
  const name = pkg.freeName(`${folder}/media/image#.${image.extension}`);
  pkg.set(name, image.data);
  return name;
}
