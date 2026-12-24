/** Who is signed in, as decided by the hosting platform's sign-in service (or the dev stand-in). */
export interface SessionUser {
  /** The platform's user id. Text; do not assume a UUID (platform notes, 4.4). */
  userId: string;
  /** When this person last proved who they are (unix seconds). Drives "recent sign-in" checks. */
  authenticatedAt: number;
  /** Names this sign-in session, when the platform says. A device lock holds the sessions made on it. */
  sessionId?: string;
}

export interface AuthProvider {
  /** The signed-in person for this request, or null. Must never throw for a missing or bad session. */
  getUser(request: Request): Promise<SessionUser | null>;
  /**
   * A label a person recognises for this account, such as its email address. A PC shows it before
   * it accepts a pairing, so its owner can see whose account approved the code (a code read out to
   * someone else is then caught). Optional: when absent, or when it returns null, the user id is used.
   * SEAM: the hosted provider should return the account's verified email here.
   */
  describeUser?(userId: string): Promise<string | null>;
}
