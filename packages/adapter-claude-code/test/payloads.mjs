// Hook payloads as Claude Code 2.1.353 sent them on this machine (gate tests, 2026-12-19),
// with the user's paths replaced. AskUserQuestion is built from the documented tool_input shape
// (it is not offered in headless mode, so it could not be recorded).

const common = {
  session_id: '727ef82a-fe41-4e81-a4c2-7050b5a398ee',
  transcript_path: 'C:\\Users\\Tester\\.claude\\projects\\C--work-demo\\727ef82a-fe41-4e81-a4c2-7050b5a398ee.jsonl',
  cwd: 'C:\\work\\demo-project',
};

export const sessionStart = { ...common, hook_event_name: 'SessionStart', source: 'startup' };

export const userPromptSubmit = {
  ...common,
  prompt_id: '03474972-16e7-49f8-b728-283927c7dc52',
  permission_mode: 'auto',
  hook_event_name: 'UserPromptSubmit',
  prompt: 'Refactor the billing module and tell me when done.',
};

export const stop = {
  ...common,
  prompt_id: '03474972-16e7-49f8-b728-283927c7dc52',
  permission_mode: 'auto',
  effort: { level: 'medium' },
  model: 'claude-haiku-5-5',
  context_window: { context_window_size: 1000000 },
  hook_event_name: 'Stop',
  stop_hook_active: false,
  last_assistant_message: 'I refactored billing. Should I also update the invoice tests?',
  background_tasks: [],
  session_crons: [],
};

export const permissionRequest = {
  ...common,
  prompt_id: 'b21e6db4-707e-4c98-a26c-e3a8e95bed9b',
  permission_mode: 'default',
  effort: { level: 'medium' },
  model: 'claude-haiku-5-5',
  context_window: { context_window_size: 1000000 },
  hook_event_name: 'PermissionRequest',
  tool_name: 'Write',
  tool_input: { file_path: 'C:\\work\\demo-project\\allowed.txt', content: 'ok\n' },
  permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
};

export const askUserQuestion = {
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
    ],
  },
};

export const notification = {
  ...common,
  hook_event_name: 'Notification',
  message: 'Claude needs your permission',
  notification_type: 'permission_prompt',
};

export const sessionEnd = { ...common, hook_event_name: 'SessionEnd', reason: 'other' };
