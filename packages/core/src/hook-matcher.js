// Tool-name matching for hook and automation rules ("*", exact names, "A|B", wildcards).

/** matcher 匹配工具名：支持 `*`、`Bash|Write`、`Bash*` */
export function matcherMatches(matcher, toolName) {
  if (!matcher || matcher === '*') return true;
  const name = String(toolName || '');
  const pattern = '^(' + matcher.split('|').map((s) => s.trim()
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')).join('|') + ')$';
  try { return new RegExp(pattern).test(name); } catch { return false; }
}
