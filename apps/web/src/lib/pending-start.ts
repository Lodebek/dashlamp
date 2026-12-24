/**
 * The words of a session just started from this device, kept in memory only, so that its page can
 * show them until the computer sends the first turns of the conversation.
 */
export interface PendingStart {
  text: string;
  pcName: string;
}

const pending = new Map<string, PendingStart>();

export const setPendingStart = (sessionId: string, start: PendingStart): void => void pending.set(sessionId, start);
export const getPendingStart = (sessionId: string): PendingStart | null => pending.get(sessionId) ?? null;
export const clearPendingStart = (sessionId: string): void => void pending.delete(sessionId);
