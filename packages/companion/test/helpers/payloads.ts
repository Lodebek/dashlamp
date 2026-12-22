// Claude Code hook payloads in the shape recorded on this machine (Claude Code 2.1.353, gate
// tests of 2026-12-19). AskUserQuestion follows the documented tool_input shape.

export function claudePayloads(sessionId = '727ef82a-fe41-4e81-a4c2-7050b5a398ee', cwd = 'C:\\work\\Demo Project') {
  const common = {
    session_id: sessionId,
    transcript_path: `C:\\Users\\Tester\\.claude\\projects\\C--work-demo\\${sessionId}.jsonl`,
    cwd,
  };
  return {
    sessionStart: { ...common, hook_event_name: 'SessionStart', source: 'startup' },
    prompt: (prompt: string) => ({
      ...common,
      prompt_id: '03474972-16e7-49f8-b728-283927c7dc52',
      permission_mode: 'auto',
      hook_event_name: 'UserPromptSubmit',
      prompt,
    }),
    stop: (lastMessage: string) => ({
      ...common,
      prompt_id: '03474972-16e7-49f8-b728-283927c7dc52',
      permission_mode: 'auto',
      effort: { level: 'medium' },
      model: 'claude-haiku-5-5',
      context_window: { context_window_size: 1000000 },
      hook_event_name: 'Stop',
      stop_hook_active: false,
      last_assistant_message: lastMessage,
      background_tasks: [],
      session_crons: [],
    }),
    permission: {
      ...common,
      prompt_id: 'b21e6db4-707e-4c98-a26c-e3a8e95bed9b',
      permission_mode: 'default',
      hook_event_name: 'PermissionRequest',
      tool_name: 'Write',
      tool_input: { file_path: 'C:\\work\\Demo Project\\allowed.txt', content: 'ok\n' },
      permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
    },
    question: {
      ...common,
      permission_mode: 'default',
      hook_event_name: 'PermissionRequest',
      tool_name: 'AskUserQuestion',
      tool_use_id: 'toolu_01ABCDEF',
      tool_input: {
        questions: [
          {
            question: 'Which framework?',
            header: 'Framework',
            options: [
              { label: 'React', description: 'Component library' },
              { label: 'Vue', description: 'Progressive framework' },
            ],
            multiSelect: false,
          },
          {
            question: 'Which extras?',
            header: 'Extras',
            options: [{ label: 'Router' }, { label: 'State' }, { label: 'Tests' }],
            multiSelect: true,
          },
        ],
      },
    },
    sessionEnd: { ...common, hook_event_name: 'SessionEnd', reason: 'other' },
  };
}
