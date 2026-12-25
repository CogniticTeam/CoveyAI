// Finds text that looks like a credential, so the UI, notifications, exports and share links can mask it.
//
// One set of rules for everything a person sees. It is shape-based and cannot know every kind of secret:
// a vendor prefix, a known container (PEM, JWT, URL password, Cookie, Authorization) or a label such as
// "password:" / "密钥：" is needed. What it must never do is run in more than linear time on long text,
// so every repetition below is bounded or cannot overlap with what follows it.
//
// Not covered here on purpose: security.js redact() changes what the model receives, and
// scripts/scan-secrets.mjs guards the repository; both have their own tolerance for false positives.

export const MASK = '••••••';

/** Things people write where a value would go. Sequences such as 1234567890 are not here: they get masked. */
const PLACEHOLDER = /^(?:[xX*•.…_-]+|null|nil|none|undefined|true|false|string|number|boolean|required|optional|value|password|passwd|pass|pwd|secret|token|key)$|x{4,}|X{4,}|\*{3}|•|…|\.{3}|EXAMPLE|(?:^|[_\-./:])(?:example|placeholder|changeme|redacted|dummy)(?:$|[_\-./:])|your[_-]|^your|[_-]here$|^my[_-]|replace[_-]?me|change[_-]?me|^[<{$%]|\$\{|\{\{|process\.env|os\.environ|getenv|import\.meta/;

/** No word is this long; `pneumonoultramicroscopic…` can live with it. */
const LONG_LOWER = /[a-z]{24}/;
const LOWER = /[a-z]/, UPPER = /[A-Z]/, DIGIT = /\d/, LETTER = /[A-Za-z]/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const HEX = /^[0-9a-f]+$/i;
/** Words, identifiers, member access: `max-length`, `accessToken`, `config.auth.token2`. */
const WORDS = /^[._#$]{0,2}[A-Za-z]+(?:[-_.:/]{1,2}[A-Za-z]+)*(?::v?\d{1,3})?[:;=.]{0,3}$/;
/** `hashPassword2`, `credential.id===x`: code, not a value. */
const CODE = /^[a-z]+(?:[A-Z][a-z]+)+\d?$|^[\w.$]+[=!]==|^[A-Z][A-Za-z]+\(|^[A-Z]{2,}(?:_[A-Z0-9]+)+$/;
const MEMBER = /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+$/;
const NUMERIC = /^[\d.,:/+%~-]+$/;
const FILE_PATH = /^(?:~|\.{1,2})?\/(?:[\w.@-]+\/)*[\w.@-]+\.\w{1,8}$|^(?:~|\.{1,2})\/|^[A-Za-z]:\\|^[\w.-]+\.(?:js|ts|tsx|jsx|mjs|cjs|py|go|rs|java|rb|sh|md|txt|json|ya?ml|toml|env|pem|key|crt|p8|p12|html|css|png|jpe?g|svg|pdf|log|conf|ini)$/i;
const ABSOLUTE_PATH = /^(?:[a-z]+:)?\/(?:[a-z._-]+\/)+[a-z._-]*$|^\/(?:Users|home|etc|var|usr|opt|tmp|private|Applications|Library|srv|root|dev|mnt|api|v\d)\//;

function classes(value) {
	return Number(LOWER.test(value)) + Number(UPPER.test(value)) + Number(DIGIT.test(value)) + Number(/[^A-Za-z0-9]/.test(value));
}

/** Shannon entropy in bits per character. */
function entropy(value) {
	const counts = new Map();
	for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
	let bits = 0;
	for (const count of counts.values()) bits -= (count / value.length) * Math.log2(count / value.length);
	return bits;
}

/** The longest run without separators; `sk-learn-tutorial-part-2` has none worth the name. */
function longestRun(value) {
	let best = 0;
	for (const part of value.split(/[^A-Za-z0-9]+/)) best = Math.max(best, part.length);
	return best;
}

const looksCode = value => MEMBER.test(value) || WORDS.test(value) || CODE.test(value) || FILE_PATH.test(value) || ABSOLUTE_PATH.test(value) || /[()[\]{}]/.test(value) || /^[a-z][a-z0-9+.-]*:\/\//i.test(value);

/** A value after "password" / 密码: short ones count, plain words and numbers with units do not. */
function isPassword(value, quoted) {
	if (value.length < 6 || value.length > 256 || PLACEHOLDER.test(value)) return false;
	if (/^\d+$/.test(value)) return true;
	if (NUMERIC.test(value) || FILE_PATH.test(value) || ABSOLUTE_PATH.test(value)) return false;
	if (WORDS.test(value) || CODE.test(value) || (!quoted && looksCode(value))) return false;
	return classes(value) >= 2;
}

/** A value after "token" / "secret" / "api key" / 密钥: letters and digits mixed, or long and disordered. */
function isToken(value) {
	if (value.length < 8 || PLACEHOLDER.test(value) || NUMERIC.test(value)) return false;
	if (LONG_LOWER.test(value) && !/[()/]/.test(value)) return true;
	if (looksCode(value)) return false;
	if (!LETTER.test(value) || !DIGIT.test(value)) return value.length >= 24 && classes(value) >= 2 && entropy(value) >= 3.5;
	return value.length >= 12 || classes(value) >= 3 || entropy(value) >= 2.5;
}

/** A value after a bare "key" or in a URL, where ids and hashes are common: only clearly random strings. */
function isRandom(value) {
	return value.length >= 20 && !UUID.test(value) && !HEX.test(value) && isToken(value) && longestRun(value) >= 12 && entropy(value) >= 3.2;
}

const checks = {
	any: value => !PLACEHOLDER.test(value),
	mixed: value => !PLACEHOLDER.test(value) && ((DIGIT.test(value) && longestRun(value) >= 12) || longestRun(value) >= 16),
	bearer: value => !PLACEHOLDER.test(value) && !/[()]/.test(value) && (LONG_LOWER.test(value) || (value.length >= 8 && DIGIT.test(value) && LETTER.test(value)) || (value.length >= 16 && classes(value) >= 2 && !WORDS.test(value.replace(/[?!]+$/, '')))),
	urlPassword: value => !PLACEHOLDER.test(value) && !/^:/.test(value),
	random: isRandom,
	queryToken: value => isToken(value) && !UUID.test(value),
};

// [kind, pattern, check, group]. Without a group the whole match is the secret. Global and sticky-free.
const VENDORS = [
	['api-key', /(?<![A-Za-z0-9_])sk-(?:proj-|svcacct-|admin-|or-v1-|ant-[a-z0-9]{1,10}-)?[A-Za-z0-9_-]{16,400}/g, 'mixed'],
	['stripe', /(?<![A-Za-z0-9])(?:sk|rk|pk)\\?_(?:live|test)\\?_[A-Za-z0-9]{10,300}|(?<![A-Za-z0-9])whsec\\?_[A-Za-z0-9+/=]{20,200}/g, 'any'],
	['github', /(?<![A-Za-z0-9])(?:gh[pousr]\\?_[A-Za-z0-9]{20,300}|github\\?_pat\\?_[A-Za-z0-9_]{20,300})/g, 'any'],
	['gitlab', /(?<![A-Za-z0-9])(?:glpat|gldt|glrt|glcbt)-[A-Za-z0-9_-]{16,300}/g, 'any'],
	['slack', /(?<![A-Za-z0-9])(?:xox[a-z]|xapp)-[A-Za-z0-9-]{10,400}/g, 'any'],
	['slack', /hooks\.slack\.com\/services\/([A-Za-z0-9/]{20,200})/g, 'any', 1],
	['aws', /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/g, 'any'],
	['tencent', /(?<![A-Za-z0-9])AKID[A-Za-z0-9]{20,60}/g, 'any'],
	['aliyun', /(?<![A-Za-z0-9])LTAI[A-Za-z0-9]{12,40}/g, 'any'],
	['google', /(?<![A-Za-z0-9])AIza[\w-]{30,60}|(?<![A-Za-z0-9])GOCSPX-[\w-]{20,60}|(?<![A-Za-z0-9])ya29\.[\w-]{20,2000}/g, 'any'],
	['api-key', /(?<![A-Za-z0-9])(?:hf|npm|gsk|r8|tvly|pplx|dop_v1|shpat|lin_api|ntn|secret|whsk|figd|re)[_-][A-Za-z0-9_-]{24,300}/g, 'mixed'],
	['api-key', /(?<![A-Za-z0-9])(?:xai|pypi|nvapi|fw|sess)-[A-Za-z0-9_-]{24,400}/g, 'mixed'],
	['sendgrid', /(?<![A-Za-z0-9])SG\.[\w-]{16,40}\.[\w-]{20,80}/g, 'any'],
	['telegram', /(?<![A-Za-z0-9])\d{8,10}:AA[\w-]{32,40}/g, 'any'],
	['zhipu', /(?<![A-Za-z0-9])[0-9a-f]{32}\.[A-Za-z0-9]{16}(?![A-Za-z0-9])/g, 'any'],
	['jwt', /(?<![A-Za-z0-9_-])eyJ[\w-]{8,8000}\.[\w-]{8,8000}(?:\.[\w-]{0,8000})?/g, 'any'],
];

const CONTAINERS = [
	['url-password', /(?<![A-Za-z0-9])[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@"'`<>]{0,200}:([^\s/"'`<>]{1,200})@/gi, 'urlPassword', 1],
	['authorization', /\bAuthorization\\?["'`]?\s{0,3}[:=]\s{0,3}\\?["'`]?(?:(?:Basic|Bearer|Token|ApiKey|Digest)\s{1,3})?([^\s"'`\\,;<>{}]{8,4000})/gi, 'bearer', 1],
	['bearer', /\bBearer\s{1,3}([\w.~+/=-]{8,4000})/gi, 'bearer', 1],
	['url-token', /[?&](?:[\w-]{0,30}(?:token|secret|password|api_?key|signature)|sig|key|auth|code|credential)=([^&\s"'`<>)\]#\\]{8,2000})/gi, 'queryToken', 1],
	['cli-password', /\b(?:mysql|mysqldump|mysqladmin|mariadb|sshpass)\b[^|;\n]{0,200}?\s-p([^\s"'`|;&]{4,128})/g, 'any', 1],
	['cli-password', /\s(?:-u|--user)[=\s]["']?[^\s:"'`]{1,100}:([^\s"'`|;&]{4,200})/g, 'cliUser', 1],
	['cli-token', /(?<![\w-])--?[\w-]{0,30}(?:password|passwd|passphrase|token|secret|api-?key)[=\s]\s{0,3}["']?([^\s"'`|;&]{6,500})/gi, 'cliFlag', 1],
];
checks.cliUser = value => !PLACEHOLDER.test(value) && !NUMERIC.test(value) && !looksCode(value);
checks.cliFlag = value => isPassword(value, false) || isToken(value);

const PASSWORD_WORDS = 'password|passwd|passphrase|passcode|pwd|credentials?|密码|密碼|口令|授权码|授權碼|激活码|激活碼|卡密';
const TOKEN_WORDS = 'api[_ -]?key|access[_ -]?key(?:[_ -]?(?:id|secret))?|secret[_ -]?(?:access[_ -]?)?(?:key|id)|(?:private|signing|encryption|master|license|subscription|service|account|auth)[_ -]?key|client[_ -]?secret|app[_ -]?secret|secret|token|authorization|cookie|session[_-]?(?:id|key|token)|密钥|密鑰|秘钥|秘鑰|金钥|金鑰|令牌|权杖|權杖|访问凭证|存取憑證|凭据|憑據';
// label, optional note in brackets, optional closing quote, separator, optional opening quote.
// Without a separator only a space or line break may follow, and the value must be clearly random.
const LABEL = new RegExp(`(?:(${PASSWORD_WORDS})|(${TOKEN_WORDS})|(?<![A-Za-z0-9])(key))(?![a-z])[\\w-]{0,20}(?:\\s?[（(][^）)\\n]{0,16}[）)])?(?:\\\\?["'\`*_]{0,3})(?:\\s{0,3}(:=|=>|[:：=|]|是|为|為|\\bis\\b)(?:\\*\\*)?|(?=\\s))\\s{0,4}`, 'gi');
const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;
const PEM_END = /-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;
const PEM_LINES = /(?:[\s+|>-]|\\[nr]|\d{1,6}\t|(?:Proc-Type|DEK-Info):[^\n]{0,80}|[A-Za-z0-9+/=]{16,}|[A-Za-z0-9+/]{1,64}={1,2})+/y;
const COOKIE = /\b(?:Set-)?Cookie\\?["'`]?\s{0,3}[:=]\s{0,3}["'`]?([^\n"'`]{8,4000})/gi;
const KEY_ID = /(?<![A-Za-z0-9])(?:AKIA|ASIA|AKID|LTAI)[A-Za-z0-9]{12,60}/g;

/** Quoted values run to their quote; bare ones stop at white space and punctuation that ends a phrase. */
function readValue(text, at) {
	let index = at;
	const escaped = text[index] === '\\' && /["'`]/.test(text[index + 1] ?? '');
	if (escaped) index += 1;
	const quote = /["'`“‘「]/.test(text[index] ?? '') ? text[index] : '';
	if (quote) index += 1;
	const close = { '“': '”', '‘': '’', '「': '」' }[quote] ?? quote;
	const limit = Math.min(text.length, index + 4000);
	let end = index;
	while (end < limit) {
		const code = text.charCodeAt(end);
		if (code <= 0x20 || code > 0x7e) break;
		const char = text[end];
		if (quote ? char === close || (escaped && char === '\\') : /["'`,;&|<>(){}[\]\\]/.test(char)) break;
		end += 1;
	}
	// A quoted value that contains spaces is a sentence or a passphrase; too uncertain to hide.
	if (quote && end < limit && text[end] !== close && !(escaped && text[end] === '\\')) return { start: index, end: index, quoted: true, open: false };
	const open = end >= text.length;
	if (!quote) while (end > index && /[*.:]/.test(text[end - 1])) end -= 1;
	return { start: index, end, quoted: !!quote, open };
}

function findLabelled(text, add, openAt) {
	LABEL.lastIndex = 0;
	for (let match = LABEL.exec(text); match; match = LABEL.exec(text)) {
		const start = LABEL.lastIndex;
		if (match[0].length === 0) { LABEL.lastIndex += 1; continue; }
		const value = readValue(text, start);
		if (value.open) openAt(start);
		if (value.end <= value.start) continue;
		const raw = text.slice(value.start, value.end);
		const content = value.quoted ? raw : raw.replace(/[!?]+$/, '');
		const separated = !!match[4];
		// `tokens: 4096`, `secretary`, `keyboard`: the label must end where the word ends.
		const isSecret = match[3] ? separated && isRandom(content)
			: !separated ? isRandom(content) || (/[^\x00-\x7f]$/.test(match[1] ?? match[2] ?? '') && (match[1] ? isPassword(content, value.quoted) : isToken(content)))
				: match[1] ? isPassword(content, value.quoted) || isToken(content)
					: isToken(content);
		if (isSecret) {
			add(value.start, value.end, match[1] ? 'password' : 'token');
			LABEL.lastIndex = value.end;
		}
	}
}

/** One range per run of key material, so line breaks (and diff / line-number gutters) stay in place. */
function maskPemBody(text, from, to, add) {
	const body = /[A-Za-z0-9+/=]{5,}/g;
	body.lastIndex = from;
	for (let match = body.exec(text); match && match.index < to; match = body.exec(text)) {
		if (/^\d+$/.test(match[0])) continue;
		add(match.index, Math.min(to, body.lastIndex), 'private-key');
	}
}

function findPem(text, add, openAt) {
	PEM_BEGIN.lastIndex = 0;
	for (let begin = PEM_BEGIN.exec(text); begin; begin = PEM_BEGIN.exec(text)) {
		const from = PEM_BEGIN.lastIndex;
		PEM_LINES.lastIndex = from;
		const lines = PEM_LINES.exec(text);
		PEM_END.lastIndex = from;
		const end = PEM_END.exec(text);
		if (end && end.index - from <= 20_000) {
			if (/[A-Za-z0-9+/]{20}/.test(text.slice(from, end.index))) maskPemBody(text, from, end.index, add);
			PEM_BEGIN.lastIndex = PEM_END.lastIndex;
		} else if (lines) {
			if (/[A-Za-z0-9+/]{20}/.test(lines[0])) maskPemBody(text, from, PEM_LINES.lastIndex, add);
			if (PEM_LINES.lastIndex >= text.length - 64) openAt(from);
			PEM_BEGIN.lastIndex = PEM_LINES.lastIndex;
		} else if (from === text.length) openAt(from);
	}
}

function findCookies(text, add) {
	COOKIE.lastIndex = 0;
	for (let match = COOKIE.exec(text); match; match = COOKIE.exec(text)) {
		const base = COOKIE.lastIndex - match[1].length;
		const pair = /([^=;\s]{1,100})=([^;\s]{8,4000})/g;
		for (let hit = pair.exec(match[1]); hit; hit = pair.exec(match[1])) {
			if (/^(?:path|domain|expires|max-age|samesite)$/i.test(hit[1]) || !(isToken(hit[2]) || UUID.test(hit[2]))) continue;
			add(base + pair.lastIndex - hit[2].length, base + pair.lastIndex, 'cookie');
		}
	}
}

/** A secret key pasted next to its key id has no prefix of its own. */
function findKeyPairs(text, add) {
	KEY_ID.lastIndex = 0;
	for (let match = KEY_ID.exec(text); match; match = KEY_ID.exec(text)) {
		const from = KEY_ID.lastIndex;
		const near = /(?<![A-Za-z0-9+/=_.-])[A-Za-z0-9+/]{28,44}(?![A-Za-z0-9+/_.-])/g;
		const slice = text.slice(from, from + 160);
		for (let hit = near.exec(slice); hit; hit = near.exec(slice)) {
			if (classes(hit[0]) >= 3 && DIGIT.test(hit[0]) && entropy(hit[0]) >= 3.5 && !HEX.test(hit[0]) && !/^(?:AKIA|ASIA|AKID|LTAI)/.test(hit[0])) add(from + hit.index, from + near.lastIndex, 'secret-key');
		}
	}
}

/** The start of a key that was cut off (a shortened title): too short for the rules above, still a leak. */
const CLIPPED = /(?<![A-Za-z0-9_])(?:sk-|(?:sk|rk|pk)_(?:live|test)_|gh[pousr]_|github_pat_|glpat-|xox[a-z]-|AKIA|ASIA|AKID|LTAI|AIza|hf_|gsk_|xai-|eyJ)[\w.-]{4,}(?=(?:…|\.{3})?$)/;

// Any of these must be present for a text to hold something the rules can find. Skips most messages cheaply.
const HINT = /sk[-_\\]|[rp]k\\?_|gh[pousr]\\?_|github|gl[a-z]{2,3}-|xox|xapp|slack|AKI|ASIA|LTAI|AIza|GOCSPX|ya29|(?:hf|npm|gsk|r8|tvly|pplx|v1|shpat|api|ntn|secret|whsk|whsec|figd|re)[_-]|(?:xai|pypi|nvapi|fw|sess)-|SG\.|:AA|[0-9a-f]{32}\.|eyJ|BEGIN |:\/\/|bearer|authorization|[?&]|cookie|mysql|mariadb|sshpass|-u|--|pass|pwd|credential|key|secret|token|session|密码|密碼|口令|授权码|授權碼|激活|卡密|密钥|密鑰|秘钥|秘鑰|金钥|金鑰|令牌|权杖|權杖|凭证|憑證|凭据|憑據/i;

/**
 * Ranges of `text` that look like credentials: sorted, not overlapping.
 * @param {string} text
 * @param {{ clipped?: boolean, onOpen?: (index: number) => void }} [options]
 *   clipped: the text may end in the middle of a key. onOpen: a value starts here and runs to the end.
 * @returns {Array<{ start: number, end: number, kind: string }>}
 */
export function findSecrets(text, { clipped = false, onOpen } = {}) {
	if (typeof text !== 'string' || text.length < 6 || !HINT.test(text)) return [];
	const found = [];
	const add = (start, end, kind) => { if (end > start) found.push({ start, end, kind }); };
	const openAt = index => onOpen?.(index);
	for (const [kind, pattern, check, group] of [...VENDORS, ...CONTAINERS]) {
		pattern.lastIndex = 0;
		for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
			const value = group ? match[group] : match[0];
			if (!checks[check](value)) continue;
			// Groups sit at the end of their match, except the password in a URL, which `@` follows.
			const end = pattern.lastIndex - (kind === 'url-password' ? 1 : 0);
			add(end - value.length, end, kind);
		}
	}
	findPem(text, add, openAt);
	findCookies(text, add);
	findKeyPairs(text, add);
	findLabelled(text, add, openAt);
	if (clipped) {
		const cut = CLIPPED.exec(text);
		if (cut && /\d|[A-Za-z]{8}/.test(cut[0].slice(4))) add(cut.index, cut.index + cut[0].length, 'clipped');
	}
	if (found.length < 2) return found;
	found.sort((a, b) => a.start - b.start || b.end - a.end);
	const merged = [found[0]];
	for (const range of found.slice(1)) {
		const last = merged.at(-1);
		if (range.start < last.end) last.end = Math.max(last.end, range.end);
		else merged.push(range);
	}
	return merged;
}

/** Kinds shown without any of their characters: they are short, or guessable from a few. */
const OPAQUE = new Set(['password', 'url-password', 'cli-password', 'private-key', 'cookie', 'authorization']);

/** `sk-a••••••9f3c`: enough to tell two keys apart. Short values keep less, passwords keep nothing. */
export function maskValue(value, kind = '', { tail = true } = {}) {
	if (OPAQUE.has(kind) || value.length < 12) return MASK;
	if (value.length < 20) return value.slice(0, 3) + MASK;
	return value.slice(0, 4) + MASK + (tail && value.length >= 24 && kind !== 'clipped' ? value.slice(-4) : '');
}

/** Replaces every credential-shaped part of `text`. `mask` overrides how one value is shown. */
export function maskSecrets(text, { clipped = false, mask = maskValue } = {}) {
	if (typeof text !== 'string') return '';
	const ranges = findSecrets(text, { clipped });
	return ranges.length ? replaceRanges(text, ranges, mask) : text;
}

function replaceRanges(text, ranges, mask) {
	let out = '';
	let at = 0;
	for (const { start, end, kind } of ranges) {
		out += text.slice(at, start) + mask(text.slice(start, end), kind);
		at = end;
	}
	return out + text.slice(at);
}

// The last word of a text that is still arriving: it may be the first half of a key.
const LAST_WORD = /[^\s"'`,;(){}[\]<>|\u2e80-\uffff]*$/;
const OPEN_URL = /[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/@]{0,200}$/i;

/**
 * Masked version of a text that is still being written. The unfinished last word is held back until it is
 * complete, so a key never appears and then turns into dots. Results only ever grow.
 */
export function maskStreaming(text, { mask = maskValue } = {}) {
	if (typeof text !== 'string' || !text) return '';
	const tail = text.slice(-4096);
	let hold = text.length - LAST_WORD.exec(tail)[0].length;
	const url = OPEN_URL.exec(tail.slice(-440));
	if (url) hold = Math.min(hold, text.length - url[0].length);
	const ranges = findSecrets(text, { onOpen: index => { hold = Math.min(hold, index); } });
	for (const range of ranges) if (range.start < hold && range.end > hold) hold = range.start;
	return replaceRanges(text.slice(0, hold), ranges.filter(range => range.end <= hold), mask);
}

const SECRET_KEY = new RegExp(`(?:${PASSWORD_WORDS}|${TOKEN_WORDS})[\\w-]{0,20}$`, 'i');
const PASSWORD_KEY = new RegExp(`(?:${PASSWORD_WORDS})[\\w-]{0,20}$`, 'i');

/** Masks every string inside a JSON value; `{"password": "…"}` counts as a label. Unchanged parts keep their identity. */
export function maskDeep(value, options = {}, key = '', depth = 0) {
	const mask = options.mask ?? maskValue;
	if (typeof value === 'string') {
		if (key && SECRET_KEY.test(key)) {
			const password = PASSWORD_KEY.test(key);
			if (password ? isPassword(value, true) || isToken(value) : isToken(value)) return mask(value, password ? 'password' : 'token');
		}
		return maskSecrets(value, options);
	}
	if (typeof value === 'number' && key && PASSWORD_KEY.test(key) && String(value).length >= 6) return MASK;
	if (depth > 12 || !value || typeof value !== 'object') return value;
	let changed = false;
	const next = Array.isArray(value) ? [] : {};
	for (const [name, item] of Object.entries(value)) {
		const masked = maskDeep(item, options, Array.isArray(value) ? key : name, depth + 1);
		if (masked !== item) changed = true;
		next[name] = masked;
	}
	return changed ? next : value;
}
