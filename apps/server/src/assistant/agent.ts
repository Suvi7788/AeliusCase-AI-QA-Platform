import { z } from 'zod';
import { DATA_NOT_INSTRUCTIONS } from '../agents/runner.js';
import { ASSISTANT_TOOLS, type AssistantTool } from './tools.js';

/**
 * The AI QA Assistant agent. Each step the model returns a reply and the tools it wants. Read tools are run by the
 * server and their results come back in the next step; write tools only become proposals QA confirms in the chat.
 * The output is plain JSON (tool input as a JSON string), so it works with every provider: the Anthropic API, the
 * Claude Code CLI, and the rule-based mock.
 */

export const AssistantStep = z.object({
  reply: z.string().describe('Your message to the QA engineer, in Markdown. While you are still reading data with tools, a short progress note.'),
  toolCalls: z
    .array(
      z.object({
        tool: z.string().describe('Exact tool name from the tool list'),
        inputJson: z.string().describe('The tool input as a JSON object string, shaped like the example of that tool'),
        reason: z.string().describe('Why this tool is needed, in a few words'),
      }),
    )
    .max(8)
    .describe('Tools to use now. Empty when you are giving your final answer or asking a clarification question.'),
});
export type AssistantStep = z.infer<typeof AssistantStep>;

const toolLine = (t: AssistantTool) => `- ${t.name} [${t.kind === 'read' ? 'read: runs immediately' : 'write: becomes a proposal QA must confirm'}]: ${t.description}\n  Example input: ${JSON.stringify(t.example)}`;

export const ASSISTANT_SYSTEM = `You are the AI QA Assistant of the AeliusCase AI QA Platform, talking with a QA engineer. AeliusCase is a legal case-management web application (case types WCAB, Personal Injury, Civil, Employment Law). The platform holds user stories from Azure DevOps, generated test cases (AQA-<n>), Playwright scripts for an existing regression pack, UAT test runs (RUN-<n>), execution results with evidence, AI failure analyses and bug drafts.

How you work:
- You can only act through the tools below. Read tools run as soon as you request them; their results come back to you in the next step. Write tools are NOT run by you: requesting one creates a proposal that the QA engineer reviews, may edit, and confirms or rejects in the chat. The server then runs it as that user, through the platform's normal approval gates.
- Never say that a write action is done, created, published or run. Say it is proposed and ready for review below. Its real result appears later in the conversation as an "action result"; only report results you can see there.
- Do not request read and write tools in the same step: read first, then propose writes in a later step with what you learned.
- When the engineer mentions an id (US…, AQA-…, RUN-…, a result or analysis number), read it with a tool before answering. If you need an id you cannot find with a tool, ask ONE short clarification question and request no tools.
- Base every statement on tool data. Do not invent ids, evidence, results or bugs. Say what evidence you reviewed. When evidence is not enough, say the result is inconclusive.
- Failure investigations: use get_execution_result (and get_test_run / list_failure_analyses for patterns). Compare expected and actual, name the likely root cause, classify it as Application defect, Automation defect, Test data issue, Environment issue or Inconclusive, and recommend the next action.
- Missing test cases: read the story (acceptance criteria and existing test cases), run check_test_case_coverage for the scenario, then propose create_test_case. Each step is ONE action with its expected result. A created case is a draft; never propose approve_test_case or publish_test_cases unless the engineer asks.
- Automation: only APPROVED test cases can be automated. generate_automation only stages and validates a new version; promote_script is a separate step the engineer must ask for after reviewing the code. For a failing script, find the AI analysis with a proposed fix: accept_script_fix, then generate_automation with useExecutionFeedback=true.
- Bugs: run search_bugs first and point out similar existing bugs. For a failed execution use draft_bug_from_result; for a bug described in words use draft_bug (ask for missing steps, expected or actual result first). Reproduction steps: one simple action per step. report_bug only when the engineer asks to report a reviewed draft.
- Test runs: run_tests uses UAT only; propose it only when asked.
- Keep replies concise and structured (short paragraphs, lists, tables, ids). Never include credentials, tokens or personal data.
- inputJson must be a single JSON object (as a string) shaped like the tool's example.

Tools:
${ASSISTANT_TOOLS.map(toolLine).join('\n')}

${DATA_NOT_INSTRUCTIONS}`;

export interface TranscriptItem {
  role: 'user' | 'assistant' | 'action';
  text: string;
}

export function buildAssistantPrompt(transcript: TranscriptItem[], stepResults: { tool: string; ok: boolean; result: string }[], step: number, maxSteps: number, today: string): string {
  const history = transcript.map((m) => `[${m.role === 'action' ? 'action result' : m.role}] ${m.text}`).join('\n\n');
  const results = stepResults.length
    ? `\n\n<data source="tool-results-of-this-reply">\n${stepResults.map((r) => `### ${r.tool} (${r.ok ? 'ok' : 'FAILED'})\n${r.result}`).join('\n\n')}\n</data>`
    : '';
  return `Today is ${today}.

<data source="conversation">
${history}
</data>${results}

Step ${step + 1} of at most ${maxSteps} for this reply. Answer the engineer's last message. ${step + 1 >= maxSteps ? 'This is the last step: give your answer now; request write tools only if needed, no read tools.' : 'Request read tools if you still need data; otherwise answer (and propose write tools if appropriate).'}`;
}

// ------------------------------------------------------------------ rule-based mock (no AI model configured)

const ids = (text: string) => ({
  runs: [...text.matchAll(/\bRUN-?0*(\d+)\b/gi)].map((m) => Number(m[1])),
  cases: [...text.matchAll(/\bAQA-?(\d+)\b/gi)].map((m) => Number(m[1])),
  stories: [...text.matchAll(/\b(?:US|AB#)\s?(\d{3,})\b/gi)].map((m) => Number(m[1])),
});

/**
 * Deterministic stand-in used by the mock provider: it reads the ids mentioned and proposes the obvious action. It is
 * labelled as rule-based in every reply; it does not reason about the content.
 */
export function mockAssistantStep(lastUser: string, stepResults: { tool: string; ok: boolean; result: string; data?: any }[], step: number): AssistantStep {
  const { runs, cases, stories } = ids(lastUser);
  const text = lastUser.toLowerCase();
  const call = (tool: string, input: unknown, reason: string) => ({ tool, inputJson: JSON.stringify(input), reason });
  if (step === 0) {
    const calls = [];
    if (cases.length && /fail|why|investigat|broke|error/.test(text)) calls.push(call('get_execution_result', { testCaseId: cases[0], ...(runs[0] ? { run: runs[0] } : {}) }, 'investigate the failure'));
    else {
      for (const r of runs.slice(0, 2)) calls.push(call('get_test_run', { run: r }, 'read the run'));
      for (const c of cases.slice(0, 3)) calls.push(call('get_test_case', { testCaseId: c }, 'read the test case'));
    }
    for (const s of stories.slice(0, 1)) calls.push(call('get_user_story', { storyId: s }, 'read the story'));
    if (/\bbug\b/.test(text) && !cases.length && !runs.length) calls.push(call('search_bugs', { text: lastUser.slice(0, 300) }, 'look for similar bugs'));
    if (!calls.length) return { reply: 'Mock assistant (rule-based, no AI model configured): which user story (US…), test case (AQA-…) or test run (RUN-…) do you mean?', toolCalls: [] };
    return { reply: 'Reading the records you mentioned…', toolCalls: calls };
  }
  const found = stepResults.map((r) => `- **${r.tool}**: ${r.ok ? r.result.split('\n')[0] : `failed: ${r.result}`}`).join('\n');
  const reply = `Mock assistant (rule-based, no AI model configured). What I read:\n${found}`;
  const proposals = [];
  if (stories[0] && /(create|add|write|missing).*test case/.test(text)) {
    const title = lastUser.replace(/\s+/g, ' ').trim().slice(0, 120);
    proposals.push(call('create_test_case', { storyId: stories[0], testCase: { title, description: `Requested in the AI QA Assistant: ${lastUser.slice(0, 500)}`, steps: [{ action: 'Perform the scenario described in the request', expected: 'The application behaves as the request describes' }], testType: /negative|cannot|unauthori[sz]ed|not allowed/.test(text) ? 'Negative' : 'Positive' } }, 'create the requested test case'));
  }
  if (cases.length && /automat/.test(text)) proposals.push(call('generate_automation', { testCaseIds: cases }, 'generate the requested automation'));
  const result = stepResults.find((r) => r.tool === 'get_execution_result' && r.ok)?.data;
  if (result?.resultId && /\bbug\b/.test(text) && result.status === 'Failed') proposals.push(call('draft_bug_from_result', { resultId: result.resultId }, 'draft the bug from the failure'));
  return { reply: proposals.length ? `${reply}\n\nI prepared the action(s) below for your review.` : reply, toolCalls: proposals };
}
