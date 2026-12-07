export interface Capabilities {
  permissions: string[];
  cannot: string[];
}
export interface Verdict {
  possible: boolean;
  reason: string;
  degradedNote?: string;
}

export function buildGatePrompt(request: string, caps: Capabilities): string {
  return [
    'You decide whether an Asyar Tier-2 extension can satisfy a user request.',
    'ALLOWED permissions:',
    caps.permissions.join(', '),
    'HARD LIMITS (instant no):',
    caps.cannot.join(' '),
    `User request: """${request}"""`,
    'Reply with ONLY a JSON object: {"possible": boolean, "reason": string}.',
    'If impossible, reason must name the missing capability and suggest the nearest feasible alternative.',
  ].join('\n');
}

function tryParseVerdictJson(candidate: string): Verdict | null {
  try {
    const obj = JSON.parse(candidate) as Record<string, unknown>;
    if (typeof obj === 'object' && obj !== null && typeof obj.possible === 'boolean') {
      return {
        possible: obj.possible,
        reason: String(obj.reason ?? ''),
        ...(typeof obj.degradedNote === 'string' && obj.degradedNote
          ? { degradedNote: obj.degradedNote }
          : {}),
      };
    }
  } catch {
    // ignore invalid candidate
  }
  return null;
}

export function parseVerdict(raw: string): Verdict {
  const trimmed = raw.trim();
  const direct = tryParseVerdictJson(trimmed);
  if (direct) return direct;

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    const parsedFence = tryParseVerdictJson(fenced[1].trim());
    if (parsedFence) return parsedFence;
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const sliced = tryParseVerdictJson(trimmed.slice(firstBrace, lastBrace + 1));
    if (sliced) return sliced;
  }

  const match = raw.match(/\{[^{}]*"possible"[\s\S]*?\}/);
  if (match) {
    const parsedMatch = tryParseVerdictJson(match[0]);
    if (parsedMatch) return parsedMatch;
  }

  const snippet = trimmed.slice(0, 200);
  return {
    possible: false,
    reason: snippet
      ? `Could not determine feasibility; model returned: ${snippet}`
      : 'Could not determine feasibility; refusing to guess.',
  };
}
