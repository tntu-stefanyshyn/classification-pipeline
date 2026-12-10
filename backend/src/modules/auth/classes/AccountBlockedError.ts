/** A correct login for a blocked account: displayed on the form without refreshing a session. */
export class AccountBlockedError extends Error {
  constructor() {
    super('Account is blocked');
    this.name = 'AccountBlockedError';
  }
}
