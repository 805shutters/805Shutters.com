export class IntakeError extends Error {
  status: 409 | 422 | 502;

  constructor(status: 409 | 422 | 502, message: string) {
    super(message);
    this.name = "IntakeError";
    this.status = status;
  }
}
