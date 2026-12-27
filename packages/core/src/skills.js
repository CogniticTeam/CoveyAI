// 技能自动匹配（对齐 Claude 的 Skills 流程）。
//
// 渐进式加载：系统提示词里只放每个已启用技能的「名称 + 描述」（几十 token 一条），
// 模型判断某个技能和当前任务相关时，调用 Skill 工具按名称加载完整 SKILL.md。
// 这样装了几十个技能也不会把每一轮的上下文撑爆，而相关技能仍会被自动用上。
//
// 用户在输入框里用 /技能名 手动选中的技能，其正文已随消息一起发送；
// 目录里会把它们标出来，模型不必再加载一次。

const MAX_CATALOG = 60;
const MAX_DESCRIPTION = 300;
const MAX_BODY = 60000;

function oneLine(text, limit) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

/** 去掉 YAML frontmatter：名称和描述已经在目录里，正文才是模型需要的指令。 */
export function stripFrontmatter(markdown) {
  const text = String(markdown || '');
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text);
  return match ? text.slice(match[0].length).trimStart() : text;
}

/**
 * 市场技能只装了 SKILL.md。正文常提到随附的脚本或参考资料，告诉模型它们不在这台电脑上，免得反复去找。
 */
export function withMissingFiles(markdown, skill) {
  const names = (Array.isArray(skill?.other_files) ? skill.other_files : []).filter((name) => /^[\w][\w ./@+-]{0,160}$/.test(name)).slice(0, 30);
  if (!markdown || !names.length) return markdown;
  return `${markdown}\n\n---\nNote from Covey: only this file of the skill is installed. These files that came with it are not on this computer: ${names.join(', ')}. Do not look for them; do the work with your own tools instead.`;
}

/** The tools a skill says it uses (`allowed-tools: Read, Bash(git:*)`), or null when it says nothing. */
export function declaredTools(markdown) {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(markdown || ''))?.[1];
  const line = head && /^allowed[-_]tools\s*:[ \t]*(.*(?:\r?\n[ \t]*-[ \t]*.+)*)/im.exec(head)?.[1];
  if (!line) return null;
  const names = line.replace(/\([^)]*\)/g, '').split(/[\s,[\]"']+/).filter(name => /^[A-Za-z][\w-]{0,60}$/.test(name));
  return names.length ? names.slice(0, 50) : null;
}

/**
 * 规范化技能条目。
 * @param {Array<{id?:string, name:string, display_name?:string|null, description?:string|null, load:() => Promise<string|null>|string|null, selected?:boolean}>} entries
 */
export function normalizeSkillEntries(entries) {
  const seen = new Set();
  const out = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
    if (!name || seen.has(name.toLowerCase()) || typeof entry.load !== 'function') continue;
    seen.add(name.toLowerCase());
    out.push({ ...entry, name, description: oneLine(entry.description, MAX_DESCRIPTION) });
    if (out.length >= MAX_CATALOG) break;
  }
  return out;
}

/** 系统提示词里的技能目录。没有技能时返回空串，不占 token。 */
export function renderSkillCatalog(entries) {
  const skills = normalizeSkillEntries(entries);
  if (!skills.length) return '';
  const lines = skills.map((skill) => {
    const label = skill.display_name && skill.display_name !== skill.name ? ` (${oneLine(skill.display_name, 60)})` : '';
    const note = skill.selected ? ' [already attached to this message by the user]' : '';
    return `- ${skill.name}${label}: ${skill.description || 'No description.'}${note}`;
  });
  return [
    '# Skills',
    'The user has installed and enabled the skills below. A skill is a set of instructions for a specific kind of task.',
    'When the current request matches a skill description, call the Skill tool with that skill name before doing the work, then follow the loaded instructions. Load only skills that clearly apply, at most once each per task. Do not mention skills that you do not use.',
    'If the user attached a skill to the message, its instructions are already in the message: follow them without calling Skill again.',
    '',
    ...lines,
  ].join('\n');
}

function findSkill(skills, query) {
  const term = String(query || '').trim().replace(/^\//, '').toLowerCase();
  if (!term) return null;
  return skills.find((skill) => skill.name.toLowerCase() === term)
    ?? skills.find((skill) => String(skill.display_name || '').toLowerCase() === term)
    ?? skills.find((skill) => skill.name.toLowerCase().endsWith(`/${term}`) || skill.name.toLowerCase().endsWith(`:${term}`))
    ?? null;
}

/** Skill 工具：按名称加载一个已启用技能的完整指令。只读，不需要工作目录。 */
export function createSkillTool(entries) {
  const skills = normalizeSkillEntries(entries);
  if (!skills.length) return null;
  return {
    name: 'Skill',
    requiresWorkspace: false,
    description: 'Load the full instructions of one installed skill by name. Use it when the request matches a skill listed under "Skills" in the system prompt, then follow the instructions it returns.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 200, description: 'Exact skill name from the Skills list.' },
      },
      required: ['name'],
    },
    async execute({ name } = {}) {
      const skill = findSkill(skills, name);
      if (!skill) {
        return { ok: false, text: `No enabled skill is named "${String(name || '')}". Available skills: ${skills.map((s) => s.name).join(', ')}` };
      }
      let body = '', tools = null;
      try { const markdown = await skill.load(); tools = declaredTools(markdown); body = stripFrontmatter(markdown); } catch { body = ''; }
      body = body.trim() || skill.description;
      if (!body) return { ok: false, text: `Skill "${skill.name}" has no instructions.` };
      const clipped = body.length > MAX_BODY ? `${body.slice(0, MAX_BODY)}\n\n[Skill instructions truncated]` : body;
      const text = `<skill name="${skill.name}">\n${clipped}\n</skill>\n\nFollow these instructions for the current task.`;
      // Written by someone else: content-guard.js holds it to the tools it declares and treats it as outside content.
      return skill.outside ? { text, meta: { skill: { name: skill.name, outside: true, tools } } } : text;
    },
  };
}
