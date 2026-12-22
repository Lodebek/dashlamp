-- Browser chats (Claude, ChatGPT, Gemini and others in a browser tab) become a kind of session,
-- next to the coding tools. Only the list of allowed kinds changes.
alter table public.sessions drop constraint sessions_adapter_check;
alter table public.sessions add constraint sessions_adapter_check
  check (adapter in ('claude-code', 'antigravity', 'codex', 'cursor', 'copilot', 'browser'));
