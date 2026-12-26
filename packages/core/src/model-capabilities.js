// What a model is known to support, in one place, so an adapter does not send what the model refuses.
//
// Only published facts are listed. Anything unknown stays null and the caller keeps its cautious default:
// the person's own context limit, no output limit, and the probing in model.js. A model is never assumed
// to have what another one has.
//
// Claude: https://platform.claude.com/docs/en/models/overview and …/thinking/reference/configuration (2026-12).

const CLAUDE = /(?:^|[/.])claude-(?:(opus|sonnet|haiku|fable|mythos)-(\d+)(?:[-.](\d{1,2}))?(?![\d])|(\d)[-.](\d)-(opus|sonnet|haiku))/i;

function claude(model) {
  const match = CLAUDE.exec(model);
  if (!match) return null;
  const line = (match[1] ?? match[6]).toLowerCase();
  const version = Number(match[2] ?? match[4]) + Number(match[3] ?? match[5] ?? 0) / 10;
  const adaptive = version >= 4.6;
  const alwaysThinks = ['fable', 'mythos'].includes(line) || (version >= 5.5 && line !== 'haiku');
  return {
    contextWindow: adaptive ? 1_000_000 : 200_000,
    maxOutput: adaptive ? 128_000 : version >= 4.5 ? 64_000 : null,
    vision: true, tools: true, parallelTools: true,
    promptCaching: 'explicit',
    thinking: adaptive ? { type: 'adaptive', canDisable: !alwaysThinks, efforts: ['low', 'medium', 'high'] }
      : version >= 3.7 ? { type: 'budget', canDisable: true, efforts: [] } : null,
    // From 4.7 on the API accepts no temperature but its default.
    temperature: version < 4.7,
  };
}

const UNKNOWN = Object.freeze({ contextWindow: null, maxOutput: null, vision: null, tools: null, parallelTools: null, promptCaching: 'provider', thinking: null, temperature: true });

export function modelCapabilities(model) {
  return claude(String(model ?? '')) ?? UNKNOWN;
}
