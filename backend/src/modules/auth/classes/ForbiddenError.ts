export class ForbiddenError extends Error {
  constructor(message = 'Administrator access required') {
    super(message);
    this.name = 'ForbiddenError';
  }
}
