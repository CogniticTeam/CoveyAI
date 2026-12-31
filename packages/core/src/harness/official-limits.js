// What Covey's own service takes in one request (validateToChatBody and the plan check in the gateway). A conversation
// that has outgrown one of these is refused, and so is every later message in it, because it only gets longer. The run
// keeps within them by making room in its history first.
import { builtinContextLimit } from '../builtin-models.js';

/** The gateway takes 1,000 messages. Making room goes well below, so it happens once in hundreds of steps. */
export const MAX_MESSAGES = 940;
export const KEEP_MESSAGES = 400;
/** Of 20 pictures. */
export const MAX_PICTURES = 20;
const PICTURES_DROPPED_TOGETHER = 4; // each time changes earlier messages, which costs the prompt cache
const PICTURE_BYTES = 32768, MESSAGE_BYTES = 128, FIXED_BYTES = 512;
const MARGIN = 0.94;

const isPicture = part => part?.type === 'image_url';

/** The size the gateway counts: bytes of JSON, with a flat amount for each picture. */
export function countedBytes(messages, tools = []) {
  let pictures = 0;
  const json = JSON.stringify({ messages, tools }, (key, value) => {
    if (key.startsWith('harness_') || key.startsWith('context_') || key === 'tool_metadata') return undefined; // never sent
    if (key === 'image_url') { pictures++; return { url: '[image]' }; }
    return value;
  });
  return Buffer.byteLength(json) + PICTURE_BYTES * pictures + MESSAGE_BYTES * messages.length + FIXED_BYTES;
}

/** How much of `messages` fits, as a share of 1. The plan's limit is counted as four bytes a token. */
export function roomFor(messages, tools, contextTokens = builtinContextLimit()) {
  return contextTokens ? contextTokens * 4 * MARGIN / countedBytes(messages, tools) : Infinity;
}

/** Pictures of long ago make way for new ones. Returns the same array when there are few enough. */
export function limitPictures(messages, max = MAX_PICTURES) {
  const total = messages.reduce((sum, m) => sum + (Array.isArray(m.content) ? m.content.filter(isPicture).length : 0), 0);
  if (total <= max) return messages;
  let drop = Math.ceil((total - max) / PICTURES_DROPPED_TOGETHER) * PICTURES_DROPPED_TOGETHER;
  return messages.map(message => {
    if (!drop || !Array.isArray(message.content) || !message.content.some(isPicture)) return message;
    return { ...message, content: message.content.map(part => isPicture(part) && drop && drop-- ? { type: 'text', text: '[An earlier picture was left out: one request takes 20 pictures.]' } : part) };
  });
}
